/**
 * js/engine/plan-generator.js
 * ─────────────────────────────────────────────────────────────────────────
 * Orquestador principal del plan nutricional diario.
 *
 * Responsabilidades:
 *  - Definir las 5 tomas del día (desayuno, comida, cena, snack, snack 2)
 *  - Sanear los datos de entrada (perfil calculado + preferencias + tienda)
 *  - Repartir el presupuesto diario de forma DINÁMICA entre tomas: nada de
 *    porcentajes fijos aislados por toma. Cada toma puede gastar hasta lo
 *    que quede del día, reservando siempre lo mínimo realista para las
 *    tomas que faltan (lookahead), para que una toma barata deje margen a
 *    las siguientes y una toma cara no las deje sin presupuesto.
 *  - El presupuesto es una restricción DURA desde el primer plato elegido,
 *    nunca algo que se relaja automáticamente ni se comprueba solo al final
 *  - Intentar generar el plan en niveles de relajación crecientes de
 *    tiempo/sabor/tope-25% (RELAXATION_TIERS, en dish-selector.js) — el
 *    presupuesto NO forma parte de esa escalera
 *  - Recortar el plan (nunca subir el presupuesto) si el rebalanceo de
 *    proteína/calorías lo empuja por encima del presupuesto
 *  - Puntuar cada plan candidato y quedarse con el mejor
 *  - Construir un informe transparente: qué se relajó, qué se simplificó,
 *    y — solo si de verdad no hay solución — el mínimo real que haría
 *    falta, no un aviso genérico
 *  - GARANTIZAR que generateDietPlan() nunca lance una excepción ni deje de
 *    devolver un plan
 *
 * Depende de:
 *   js/data/dishes.js          (DISH_DB, referenciada indirectamente)
 *   js/core/utils.js           (round1, round2)
 *   js/core/meal-helpers.js    (getMealTotals, sumMeals, spentMeal,
 *                               estimateMealPrep, mergeDuplicateFoods,
 *                               removeLeastUsefulItem)
 *   js/core/pricing.js         (priceDishAtStore, DEFAULT_STORE_ID,
 *                               PRICE_CATALOGS, normalizeIngredientKey)
 *   js/core/budget.js          (computeDayPurchaseCost — coste de COMPRA
 *                               agregado del día, el tope real del
 *                               presupuesto; estimateItemsMarginalPurchaseCost,
 *                               addItemsToPurchaseState — coste de compra
 *                               MARGINAL durante la construcción del día,
 *                               ver "Presupuesto: coste de compra, no de
 *                               uso" más abajo)
 *   js/core/pantry.js          (getPantryState) — OPCIONAL: si no está
 *                               cargado, el presupuesto se sigue aplicando
 *                               sobre el coste de compra real, solo que
 *                               sin descuento de despensa
 *   js/engine/dish-selector.js (RELAXATION_TIERS, MAX_RELAXATION_TIER,
 *                               MIN_PORTION_SCALE, pickDish,
 *                               buildMealFromDish, buildPlaceholderDish,
 *                               enforce25PercentRule, findCapViolations,
 *                               estimateAbsoluteMinPurchaseCost)
 *
 * ── Presupuesto: coste de COMPRA, no de uso (2026-08-07, profundizado 2026-08-08b) ─
 * `data.budget` significa "cuánto estoy dispuesto a pagar HOY en caja para
 * este día de comidas" — coste de COMPRA (purchaseCost), no la suma de lo
 * que técnicamente se consume (usageCost). Rediseño original (2026-08-07):
 * antes, `data.budget` limitaba usageCost durante TODO el pipeline
 * (selección de plato, recorte, verificación) y purchaseCost solo se
 * calculaba después, ya en la lista de la compra — así un plan podía
 * "caber" en 8€ de usageCost y costar 19€ reales en caja, sin que el
 * generador se enterase nunca. Ese rediseño arregló la VERIFICACIÓN final
 * (punto 2 de abajo) pero dejó la CASCADA de selección (dish-selector.js)
 * decidiendo todavía por usageCost — un plato "barato de usar" podía
 * seguir obligando a comprar un envase caro entero sin que la cascada lo
 * supiera al elegir, solo se corregía a posteriori recortando.
 *
 * Rediseño profundizado (2026-08-08b) — ahora las DOS capas usan coste de
 * compra, no solo la de verificación:
 *
 *   1. La CASCADA de selección de plato (pickDish, dish-selector.js) AHORA
 *      pregunta el coste de compra MARGINAL de cada candidato
 *      (estimateScaledPurchaseImpact → js/core/budget.js,
 *      estimateDishMarginalPurchaseCost) — cuánto SUMA ese plato a lo que
 *      ya se va a comprar hoy, dado lo que las tomas anteriores de este
 *      mismo intento ya comprometieron (`committedGrams`, mantenido aquí
 *      abajo en attemptPlanAtTier) y la despensa real (`pantryState`). Ya
 *      NO decide por usageCost — ver cabecera de dish-selector.js para el
 *      detalle completo y el porqué (ejemplo yogur 1kg/3€ vs. 100g/1€).
 *   2. Una vez el plan candidato del día está construido, se calcula el
 *      coste de compra AGREGADO real (computeDayPurchaseCost, consciente
 *      de despensa) y ESE es el número que se hace cumplir de verdad
 *      (enforcePurchaseBudgetCap) — la red de seguridad FINAL, sin
 *      cambios de diseño en este rediseño (sigue recortando si el
 *      rebalanceo de macros empuja el coste por encima). Se usa en
 *      scorePlan() para comparar candidatos entre tiers, y se reporta como
 *      violación en verifyPlanFeasibility() — total.purchaseCost es la
 *      fuente de verdad del presupuesto; total.cost (usageCost) se
 *      conserva como dato informativo aparte ("cuánto se consume
 *      realmente"), nunca como el tope.
 *   3. Si ni recortando el plan al máximo razonable el coste de compra
 *      real entra en el presupuesto, se reporta honestamente como
 *      inviable (violación "budget") — nunca se falsea el número ni se
 *      esconde purchaseCost.
 *
 * En resumen: antes, purchaseCost era solo una VERIFICACIÓN a posteriori;
 * ahora es también la SEÑAL que decide qué platos se eligen desde el
 * principio, y la verificación sigue existiendo como red de seguridad —
 * nunca "confiar y ya está" en que la cascada acertó.
 *
 * ── Reserva de presupuesto para diversidad (2026-08-19c) ─────────────────
 * `data.budget` (lo que el usuario eligió, ej. 17€) sigue siendo — y debe
 * seguir siendo siempre — el ÚNICO techo real: `mealCap`/`remainingBudget`
 * (el límite duro que nunca se cruza), `enforcePurchaseBudgetCap`,
 * `verifyPlanFeasibility` (violación "budget"), `scorePlan`
 * (`budgetOverrun`) y `budgetDelta` del informe se calculan TODOS contra
 * `data.budget` sin excepción — un plan de 16,50€ con `data.budget=17`
 * sigue siendo "ahorraste 0,50€ de los 17€ disponibles", nunca se compara
 * contra ningún número reducido.
 *
 * Lo que SÍ cambia: `data.targetBudget` (nuevo, derivado — ver
 * `sanitizeInputs`) es un objetivo interno MENOR que `data.budget`
 * (`BUDGET_RESERVE_RATIO`, hoy 12% — 17€ → objetivo ≈14,96€), usado
 * ÚNICAMENTE para calcular `targetSpend` (la cuota orientativa por toma
 * que ve `pickDish`/`isBudgetTight`/`allocationScore` en dish-selector.js)
 * en vez de `data.budget * ratio`. Motivo: con `targetSpend` anclado al
 * presupuesto COMPLETO, `isBudgetTight()` entraba en modo "tight"
 * (decide casi solo por proteína/€, ver dish-selector.js) para cualquier
 * toma cuyo `mealCap` no tuviera un colchón generoso por encima de esa
 * cuota completa — en la práctica, la mayoría de las tomas, incluso con
 * presupuestos no especialmente ajustados (medido con el stress-test de
 * 1000 generaciones de la sesión 2026-08-19b). Al apuntar la cuota
 * orientativa un poco más abajo, sobra margen real entre `targetSpend` y
 * el techo duro `mealCap` — modo "allocation" (más equilibrado entre
 * macros/diversidad/eficiencia) se activa con más frecuencia, y ese
 * margen queda disponible para que la cascada elija un plato mejor
 * (mejor macroFit, más variado) cuando de verdad hace falta, sin que eso
 * cuente nunca como "sobre lo previsto" contra el presupuesto real del
 * usuario — `allocationScore()` (dish-selector.js) ya premia igual de
 * bien gastar hasta `maxCost` que gastar justo `targetSpend`, así que
 * usar la reserva nunca penaliza el score de un candidato.
 *
 * MEDIDO (stress-test de 1000 generaciones, sesión 2026-08-19c): la reserva
 * de arriba por sí sola NO mueve las cifras de forma medible. Dos motivos
 * estructurales: (1) la factibilidad -- si `attemptPlanAtTier` escala de
 * tier por "no cabe en el presupuesto" -- se decide en pickDish() SOLO
 * contra `maxCost` (=mealCap, el techo duro sin reservar), `targetSpend`
 * nunca entra en ese filtro; (2) dentro de `scoreDishForSelection`,
 * `macroFit*100` domina sobre `allocation*30` por ~33x, así que mover el
 * "ideal" de `allocationScore` un 12% apenas cambia el ranking. La reserva
 * de `targetBudget` se deja tal cual (es inofensiva y sigue documentada
 * arriba) pero el mecanismo que de verdad reduce tier escalation por
 * presupuesto es el reparto secuencial de abajo, que sí actúa sobre
 * `mealCap` (el techo de FACTIBILIDAD).
 *
 * ── Reparto secuencial del presupuesto (2026-08-19d) ──────────────────────
 * Motivo: `mealCap` (el techo duro que ve pickDish) se calculaba como
 * `remainingBudget - reserveForRest`, donde `reserveForRest` solo reserva
 * el MÍNIMO ABSOLUTO de las tomas siguientes. Eso deja a la primera toma
 * del día (desayuno) gastar hasta el 100% del margen del día por encima de
 * los mínimos, sin importar su peso calórico real (24%) -- y si lo agota,
 * las tomas siguientes quedan ancladas cerca de su propio mínimo absoluto,
 * lo que dispara tier escalation para ELLAS por simple orden de llegada,
 * no porque el día en conjunto sea ajustado.
 *
 * Ahora cada toma recibe además un `fairShareCap`: su propio mínimo
 * absoluto + una porción del margen restante (por encima de los mínimos de
 * TODO lo que queda, esta toma incluida) proporcional a su `ratio`
 * calórico -- la misma proporcionalidad que ya usa `targetSpend`.
 *
 * MEDIDO (stress-test de 1000 generaciones, sesión 2026-08-19d): aplicar
 * `fairShareCap` a plena fuerza (`mealCap = Math.min(hardCap,
 * fairShareCap)`) SÍ reduce violaciones de calorías (-53%, 36→17) pero
 * estrecha de forma notable la cobertura de platos en las tomas que van
 * primero -- desayuno 98.4%→79.7%, comida 84.5%→64.5% -- y sube un 25% las
 * violaciones de cap25 (253→317). Contradice el objetivo de "conservar la
 * diversidad actual". Por eso `mealCap` real usa `blendedCap`, una
 * combinación convexa entre `hardCap` (0% de recorte) y `fairShareCap`
 * (100%) ponderada por `SEQUENCING_BLEND_RATIO` (ver esa constante más
 * abajo para el valor actual y el razonamiento) -- da solo PARTE de la
 * protección de tier escalation, a cambio de perder mucha menos cobertura
 * en las tomas tempranas. `mealCap` final es siempre
 * `Math.min(hardCap, blendedCap)`: nunca puede ser MÁS permisivo que
 * antes de 2026-08-19d (hardCap no cambia), y siempre
 * `>= minCostByCategory` de esa toma cuando el día es factible en conjunto
 * (blendedCap es una combinación convexa de dos valores que ya cumplen
 * eso) -- así que la garantía de factibilidad por inducción documentada
 * arriba (`reserveForRest`) queda intacta sin cambios.
 *
 * Expone (global):
 *   generateDietPlan(profile, data) → { meals, total, report }
 *     total.cost         = usageCost del día (informativo)
 *     total.purchaseCost = coste de COMPRA real del día — el que respeta
 *                           el presupuesto
 *     report.status es siempre uno de: 'perfect' | 'adjusted' | 'minimal'
 *     (o 'unavailable' únicamente ante un error técnico inesperado)
 *     report.targetBudget = objetivo interno con reserva (informativo/
 *       depuración — nunca es lo que se compara contra purchaseCost)
 *   regenerateSingleMeal(entry, mealKey, pantryState) → { meal, tier } |
 *     { error } — per-meal editing (2026-08-20g), ver esa sección más
 *     abajo. Re-elige UN plato para una toma de un plan de PLATO ya
 *     confirmado, sin regenerar las otras 4.
 *   tiempoDeLaToma(opciones, mealKey) → minutos para cocinar esa toma
 *     (tiempo de cada toma, 2026-10-31), o null.
 * ─────────────────────────────────────────────────────────────────────────
 */

// ── Definición de las tomas del día ──────────────────────────────────────

/**
 * Ratio de calorías por toma (el de presupuesto ya NO es fijo — ver
 * allocateMealBudget más abajo). breakfast 24% / comida 30% / cena 23% /
 * snack 12% / snack2 11%.
 *
 * Se añadió un segundo snack (antes eran 4 tomas) para levantar el techo
 * calórico diario alcanzable: con 4 tomas y MAX_PORTION_SCALE, objetivos
 * de volumen altos (3100-3700 kcal) quedaban estructuralmente 600-1400
 * kcal por debajo del objetivo — no había suficiente "espacio" en el día
 * para llegar, sin importar qué tan bien se escalaran los platos. Un
 * quinto bloque reutiliza la misma categoría "snack" (42 platos en
 * DISH_DB, de sobra para dos bloques sin repetición) en vez de inventar
 * una categoría nueva.
 */
var MEAL_DEFS = [
  { key: "breakfast", label: "Desayuno", category: "desayuno", ratio: 0.24 },
  { key: "lunch",     label: "Comida",   category: "comida",   ratio: 0.30 },
  { key: "dinner",    label: "Cena",     category: "cena",     ratio: 0.23 },
  { key: "snack",     label: "Snack 1",  category: "snack",    ratio: 0.12 },
  { key: "snack2",    label: "Snack 2",  category: "snack",    ratio: 0.11 }
];

// ── Días de 3 tomas con presupuesto bajo (2026-09-01) ──────────────────
// Por debajo de este presupuesto el día se genera SIN snacks: desayuno,
// comida y cena, con las calorías del día repartidas entre las tres.
//
// No es un ahorro: se midió y la compra sale prácticamente igual (7,22 €
// frente a 7,04 € en el día más barato posible), porque con menos tomas
// cada una es mayor y hace falta comprar más de cada cosa. Es una decisión
// de CALIDAD, y es petición explícita del usuario: con poco dinero prefiere
// tres comidas de verdad antes que cinco raciones pequeñas.
//
// Automático a propósito -- no hay casilla que marcar. El umbral queda
// entre el tramo "Muy ajustado" (8 €, sin snacks) y "Ajustado" (12 €, con
// snacks).
var NO_SNACK_BUDGET_THRESHOLD = 10;
// Un objetivo muy PROTEICO tambien pasa a 3 tomas aunque el dinero llegue.
// Medido el 2026-09-08 sobre 8 perfiles x 4 presupuestos, 3 tomas contra 5:
// por debajo de 8 g de proteina por 100 kcal ganan las 5 tomas SIEMPRE (16 de
// 16 casos); por encima ganan las 3 mientras el presupuesto apriete, y a 20
// EUR vuelven a empatar. Los dos snacks son la parte del dia sin proteina, y
// en un objetivo denso se llevan las calorias que las principales necesitan
// para llegar: el perfil de corte pasa de 110,6 a 131,8 g sobre un objetivo
// de 136,4 y de 53% a 15,5% de dias con violacion, comprando 0,33 EUR MENOS.
//
// No es un umbral de dinero: un objetivo de 3871 kcal gana con 5 tomas hasta
// a 12 EUR, y uno de 1200 kcal pierde con 5 tomas incluso a 16. Lo que decide
// es la densidad del OBJETIVO, no cuanto se puede gastar.
var DENSE_TARGET_PROTEIN = 8;
var DENSE_TARGET_BUDGET_CEILING = 18;

/**
 * Tomas del día según el presupuesto: las 5 de siempre, o 3 sin snacks
 * cuando el dinero aprieta. Los ratios se renormalizan para que el día
 * siga sumando el 100% de las calorías objetivo -- comer 3 veces no es
 * comer menos, es repartir lo mismo en menos platos.
 *
 * Y 3 tomas tambien cuando el OBJETIVO es muy proteico y el dinero aprieta
 * (ver DENSE_TARGET_PROTEIN): ahi los snacks no son un extra, son dos huecos
 * sin proteina que el dia no puede permitirse.
 *
 * @param {number} budget
 * @param {object} [profile] - perfil calculado; sin el solo se aplica la
 *   regla de presupuesto, que es el comportamiento historico.
 * @returns {object[]} misma forma que MEAL_DEFS
 */
function mealDefsForBudget(budget, profile) {
  var conPresupuesto = (typeof budget === "number" && isFinite(budget));
  var porDinero = conPresupuesto && budget < NO_SNACK_BUDGET_THRESHOLD;
  var densidad = (profile && profile.calories > 0 && typeof profile.protein === "number")
    ? (100 * profile.protein / profile.calories) : 0;
  var porDensidad = densidad >= DENSE_TARGET_PROTEIN
    && conPresupuesto && budget < DENSE_TARGET_BUDGET_CEILING;
  if (!porDinero && !porDensidad) {
    return MEAL_DEFS;
  }
  var three = MEAL_DEFS.filter(function (d) {
    return d.key === "breakfast" || d.key === "lunch" || d.key === "dinner";
  });
  var sum = three.reduce(function (a, d) { return a + d.ratio; }, 0);
  return three.map(function (d) {
    return { key: d.key, label: d.label, category: d.category, ratio: d.ratio / sum };
  });
}

/**
 * Tolerancia usada únicamente para el rebalanceo interno (convergencia de
 * rebalancePlan). No decide qué nivel de relajación usar — eso lo decide
 * verifyPlanFeasibility() contra las cifras ORIGINALES del usuario.
 */
var MACRO_TOLERANCE_TIERS = [
  { kcalPct: 0.10, proteinG: 10, carbsG: 15 },
  { kcalPct: 0.15, proteinG: 18, carbsG: 30 },
  { kcalPct: 0.25, proteinG: 25, carbsG: 40 }
];

var HEADLINES = {
  perfect:  "Plan generado exactamente según tus preferencias.",
  adjusted: "Plan generado ajustando algunas preferencias para poder completarlo.",
  minimal:  "No fue posible respetar tus preferencias con los datos actuales; este es el mejor plan disponible."
};

/**
 * Fracción de `data.budget` que se reserva como margen de diversidad —
 * ver "Reserva de presupuesto para diversidad" en la cabecera del
 * archivo. Solo afecta a `data.targetBudget` (la cuota ORIENTATIVA por
 * toma); el techo duro real (`data.budget`) nunca se toca. 0.12 (12%) es
 * un primer ajuste razonado: sobre los presupuestos calibrados
 * (`js/data/budget-presets.js` — Ajustado 15€/Equilibrado 20€/Amplio
 * 28€) deja una reserva de ~1,80€/2,40€/3,36€, en la misma magnitud que
 * el ejemplo que motivó este cambio (17€ → objetivo ≈15€, reserva ≈2€).
 * Si una futura sesión lo recalibra, repetir el stress-test de 1000
 * generaciones (ver STATE.md, sesión 2026-08-19b) antes/después para
 * confirmar el efecto real, no asumirlo.
 */
var BUDGET_RESERVE_RATIO = 0.12;

/**
 * Tope de cordura: un ingrediente no puede superar en un día esta
 * proporción de su mayor ración CURADA (dishes.js). Ver applyPortionSanity
 * para el bug real y la medición. 2.5 es un primer corte conservador,
 * pensado para revisarse con uso real, no un número definitivo.
 */
var PORTION_CAP_MULTIPLIER = 2.5;

/**
 * Si pasarse del borde de un envase consume menos de esta fracción del
 * paquete, se recorta el plan HASTA el borde en vez de comprar un paquete
 * entero más. Fracción y no gramos fijos porque los envases van de 100 g a
 * 1 kg.
 *
 * El ahorro en dinero es MODESTO y conviene no venderlo de más: 804,60 EUR
 * -> 799,22 EUR sobre 60 planes (~5,40 EUR, 0,7%). Se queda ahí porque la
 * compensación de kcal vuelve a añadir gramos que cuestan dinero. Lo que
 * de verdad arregla es la sensación de absurdo de comprar dos bolsas para
 * usar el 2% de la segunda.
 */
var PACKAGE_TRIM_RATIO = 0.20;

/**
 * Cuánto se aplica el recorte proporcional (`fairShareCap`) del "Reparto
 * secuencial del presupuesto" (ver cabecera del archivo) sobre `mealCap`.
 * 0 = sin efecto (mealCap = hardCap, comportamiento de antes de
 * 2026-08-19d). 1 = recorte proporcional COMPLETO (lo que se probó primero
 * en 2026-08-19d: redujo violaciones de calorías un 53% pero le costó
 * ~20pp de cobertura de platos en desayuno y comida, y SUBIÓ un 25% las
 * violaciones de cap25 -- ver STATE.md, sesión 2026-08-19d). 0.5 es un
 * punto medio deliberado tras ese resultado: aplica solo la mitad del
 * recorte proporcional para conservar parte de la protección de tier
 * escalation sin sacrificar tanta cobertura en las tomas tempranas. Si se
 * recalibra, repetir el stress-test de 1000 generaciones (mismo perfil fijo
 * que sesiones anteriores) antes/después -- este valor NO se ha ajustado
 * por intuición, cada cambio se mide.
 */
var SEQUENCING_BLEND_RATIO = 0.5;

/**
 * Cuanto MAS puede gastar un dia cuando la compra es para varios dias.
 *
 * El motor genera cada dia por separado y comprobaba su presupuesto como si
 * ese dia fuera a la tienda solo. Eso es PESIMISTA y se nota: medido el
 * 2026-09-08 sobre los cuatro tramos y los tres objetivos, planificar 7
 * dias sale entre un 22% y un 34% mas barato POR DIA, porque un paquete se
 * paga una vez y rinde en varios. En el perfil de corte eso son unos 4 EUR
 * al dia que existen de verdad y que no se gastaban nunca -- y son los que
 * dejaban la comida en 2,6 platos alcanzables de 162.
 *
 * ── Lo que se probo ANTES y se tiro ────────────────────────────────────
 * Arrastrar los gramos ya comprados de un dia al siguiente. Suena mas
 * correcto y es peor, porque enforcePurchaseBudgetCap() y
 * computeDayPurchaseCost() valoran el dia EN SOLITARIO: el selector veia
 * coste casi cero y elegia caro, y luego el informe recalculaba el dia
 * entero a precio completo. Medido: las violaciones de recomp pasaban del
 * 5,0% al 62,5% y los dias "perfect" del 64,3% al 19,3%. Descartado.
 *
 * ── De donde salen estas dos cifras ────────────────────────────────────
 * No son una constante a ojo: son el margen MAS ALTO con el que NINGUN plan
 * supera el presupuesto que el usuario eligio, buscado a mano.
 *
 *   3 dias  x1,03   0% de planes por encima (con x1,05 ya se pasa el 1,8%
 *                   de los de volumen, y en silencio: el dia cabe en su
 *                   propio techo, es la semana la que no)
 *   7 dias  x1,15   0% de planes por encima (con x1,35, el 5%)
 *
 * Entre 3 y 7 se interpola, y fuera de ahi se sujeta. NO se extrapola: un
 * test pidiendo 14 dias descubrio que la formula lineal daba x1,32, muy por
 * encima de lo medido.
 *
 * ── Lo que gana, medido (110 planes por celda) ─────────────────────────
 *   3 dias   corte    perfect 31,8% -> 41,2%   volumen 59,1% -> 63,6%
 *   7 dias   corte    perfect 36,3% -> 54,6%   violaciones 17,7% -> 4,3%
 *            volumen  perfect 62,9% -> 65,4%
 *   recomp queda igual dentro del ruido en los dos.
 *
 * Si cambia el catalogo o los envases, esto se vuelve a medir: es una
 * propiedad de estos datos, no una constante universal.
 */
var PLAN_DAYS_BUDGET_3 = 1.03;
var PLAN_DAYS_BUDGET_7 = 1.15;

// Lo que el día 1 de un plan de varios días puede comprar de más, en
// presupuestos por día: hasta 1,6 veces el suyo (ver «Un presupuesto para
// todo el plan» en generateDietPlanDays). Lo demás de la compra del plan se
// aparta, a partes iguales, para los días que faltan.
var PLAN_DIA_1_DE_MAS = 0.6;

/** Lo que el día 1 de un plan de `n` días puede comprar de más, en presupuestos por día. */
function _diaUnoDeMas(n) {
  return n > 1 ? PLAN_DIA_1_DE_MAS : 0;
}

/**
 * Presupuesto que se le permite a UN dia dentro de un plan de N dias.
 * @param {number} budget - el que eligio el usuario, por dia
 * @param {number} planDays
 * @returns {number}
 */
function budgetForPlanDays(budget, planDays) {
  var dias = (typeof planDays === "number" && isFinite(planDays) && planDays > 1)
    ? Math.floor(planDays) : 1;
  if (dias <= 1) return budget;

  var factor;
  if (dias <= 3) {
    // De 1 (sin margen) a 3 (medido), en linea recta.
    factor = 1 + (PLAN_DAYS_BUDGET_3 - 1) * (dias - 1) / 2;
  } else if (dias >= 7) {
    // Mas alla de 7 no se ha medido nada: se queda en lo ultimo que si.
    factor = PLAN_DAYS_BUDGET_7;
  } else {
    factor = PLAN_DAYS_BUDGET_3
      + (PLAN_DAYS_BUDGET_7 - PLAN_DAYS_BUDGET_3) * (dias - 3) / 4;
  }
  return round2(budget * factor);
}

/**
 * Tomas del día según el presupuesto: las 5 de siempre, o 3 sin snacks
 * cuando el dinero aprieta. Los ratios se renormalizan para que el día
 * siga sumando el 100% de las calorías objetivo -- comer 3 veces no es
 * comer menos, es repartir lo mismo en menos platos.
 *
 * Y 3 tomas tambien cuando el OBJETIVO es muy proteico y el dinero aprieta
 * (ver DENSE_TARGET_PROTEIN): ahi los snacks no son un extra, son dos huecos
 * sin proteina que el dia no puede permitirse.
 *
 * @param {number} budget
 * @param {object} [profile] - perfil calculado; sin el solo se aplica la
 *   regla de presupuesto, que es el comportamiento historico.
 * @returns {object[]} misma forma que MEAL_DEFS
 */
function mealDefsForBudget(budget, profile) {
  var conPresupuesto = (typeof budget === "number" && isFinite(budget));
  var porDinero = conPresupuesto && budget < NO_SNACK_BUDGET_THRESHOLD;
  var densidad = (profile && profile.calories > 0 && typeof profile.protein === "number")
    ? (100 * profile.protein / profile.calories) : 0;
  var porDensidad = densidad >= DENSE_TARGET_PROTEIN
    && conPresupuesto && budget < DENSE_TARGET_BUDGET_CEILING;
  if (!porDinero && !porDensidad) {
    return MEAL_DEFS;
  }
  var three = MEAL_DEFS.filter(function (d) {
    return d.key === "breakfast" || d.key === "lunch" || d.key === "dinner";
  });
  var sum = three.reduce(function (a, d) { return a + d.ratio; }, 0);
  return three.map(function (d) {
    return { key: d.key, label: d.label, category: d.category, ratio: d.ratio / sum };
  });
}

/**
 * Tolerancia usada únicamente para el rebalanceo interno (convergencia de
 * rebalancePlan). No decide qué nivel de relajación usar — eso lo decide
 * verifyPlanFeasibility() contra las cifras ORIGINALES del usuario.
 */
var MACRO_TOLERANCE_TIERS = [
  { kcalPct: 0.10, proteinG: 10, carbsG: 15 },
  { kcalPct: 0.15, proteinG: 18, carbsG: 30 },
  { kcalPct: 0.25, proteinG: 25, carbsG: 40 }
];

var HEADLINES = {
  perfect:  "Plan generado exactamente según tus preferencias.",
  adjusted: "Plan generado ajustando algunas preferencias para poder completarlo.",
  minimal:  "No fue posible respetar tus preferencias con los datos actuales; este es el mejor plan disponible."
};

/**
 * Fracción de `data.budget` que se reserva como margen de diversidad —
 * ver "Reserva de presupuesto para diversidad" en la cabecera del
 * archivo. Solo afecta a `data.targetBudget` (la cuota ORIENTATIVA por
 * toma); el techo duro real (`data.budget`) nunca se toca. 0.12 (12%) es
 * un primer ajuste razonado: sobre los presupuestos calibrados
 * (`js/data/budget-presets.js` — Ajustado 15€/Equilibrado 20€/Amplio
 * 28€) deja una reserva de ~1,80€/2,40€/3,36€, en la misma magnitud que
 * el ejemplo que motivó este cambio (17€ → objetivo ≈15€, reserva ≈2€).
 * Si una futura sesión lo recalibra, repetir el stress-test de 1000
 * generaciones (ver STATE.md, sesión 2026-08-19b) antes/después para
 * confirmar el efecto real, no asumirlo.
 */
var BUDGET_RESERVE_RATIO = 0.12;

/**
 * Tope de cordura: un ingrediente no puede superar en un día esta
 * proporción de su mayor ración CURADA (dishes.js). Ver applyPortionSanity
 * para el bug real y la medición. 2.5 es un primer corte conservador,
 * pensado para revisarse con uso real, no un número definitivo.
 */
var PORTION_CAP_MULTIPLIER = 2.5;

/**
 * Si pasarse del borde de un envase consume menos de esta fracción del
 * paquete, se recorta el plan HASTA el borde en vez de comprar un paquete
 * entero más. Fracción y no gramos fijos porque los envases van de 100 g a
 * 1 kg.
 *
 * El ahorro en dinero es MODESTO y conviene no venderlo de más: 804,60 EUR
 * -> 799,22 EUR sobre 60 planes (~5,40 EUR, 0,7%). Se queda ahí porque la
 * compensación de kcal vuelve a añadir gramos que cuestan dinero. Lo que
 * de verdad arregla es la sensación de absurdo de comprar dos bolsas para
 * usar el 2% de la segunda.
 */
var PACKAGE_TRIM_RATIO = 0.20;

/**
 * Cuánto se aplica el recorte proporcional (`fairShareCap`) del "Reparto
 * secuencial del presupuesto" (ver cabecera del archivo) sobre `mealCap`.
 * 0 = sin efecto (mealCap = hardCap, comportamiento de antes de
 * 2026-08-19d). 1 = recorte proporcional COMPLETO (lo que se probó primero
 * en 2026-08-19d: redujo violaciones de calorías un 53% pero le costó
 * ~20pp de cobertura de platos en desayuno y comida, y SUBIÓ un 25% las
 * violaciones de cap25 -- ver STATE.md, sesión 2026-08-19d). 0.5 es un
 * punto medio deliberado tras ese resultado: aplica solo la mitad del
 * recorte proporcional para conservar parte de la protección de tier
 * escalation sin sacrificar tanta cobertura en las tomas tempranas. Si se
 * recalibra, repetir el stress-test de 1000 generaciones (mismo perfil fijo
 * que sesiones anteriores) antes/después -- este valor NO se ha ajustado
 * por intuición, cada cambio se mide.
 */
var SEQUENCING_BLEND_RATIO = 0.5;

// ── Saneamiento de entrada (restricción absoluta) ─────────────────────────

function isFiniteNum(n) {
  return typeof n === "number" && isFinite(n);
}

/**
 * Sanea perfil y datos de entrada. Incluye la tienda activa: si no se
 * especifica o no existe su catálogo, cae en DEFAULT_STORE_ID (Mercadona).
 *
 * @param {object} profile
 * @param {object} data
 * @returns {{ profile: object, data: object }}
 */
function sanitizeInputs(profile, data) {
  var safeProfile = {
    calories: isFiniteNum(profile && profile.calories) && profile.calories > 0 ? profile.calories : 2000,
    protein:  isFiniteNum(profile && profile.protein)  && profile.protein  > 0 ? profile.protein  : 120,
    carbs:    isFiniteNum(profile && profile.carbs)    && profile.carbs   >= 0 ? profile.carbs    : 220,
    fats:     isFiniteNum(profile && profile.fats)     && profile.fats   >= 0 ? profile.fats      : 65
  };

  var safeTaste = (data && (data.taste === "sweet" || data.taste === "savory" || data.taste === "mixed"))
    ? data.taste
    : "mixed";

  var safeStore = (data && typeof data.store === "string" && PRICE_CATALOGS[data.store])
    ? data.store
    : DEFAULT_STORE_ID;

  var elegidoPorDia = isFiniteNum(data && data.budget) && data.budget > 0 ? data.budget : 15;
  var safePlanDays = isFiniteNum(data && data.planDays) && data.planDays > 1
    ? Math.floor(data.planDays) : 1;
  // El techo que se hace cumplir es el del DIA dentro de un plan de N dias
  // (ver PLAN_DAYS_BUDGET_3 / _7). `budgetPorDia` conserva lo que el usuario
  // eligio de verdad, porque es lo unico que se le puede decir sin mentirle.
  var safeBudget = budgetForPlanDays(elegidoPorDia, safePlanDays);
  // Cuántas tomas tiene el día sale de ese techo de siempre, también con el
  // presupuesto del plan entero: igual todos los días del plan.
  var presupuestoTomas = safeBudget;
  // Con el presupuesto del plan entero (2026-11-07, ver «Un presupuesto para
  // todo el plan» en generateDietPlanDays), el techo de este día lo pone quien
  // llama: lo que deja la compra del plan.
  if (safePlanDays > 1 && isFiniteNum(data && data.techoDelDia)) {
    safeBudget = round2(Math.max(0.01, data.techoDelDia));
  }

  var safeOverrides = {
    budget:   safeBudget,
    budgetPorDia: elegidoPorDia,
    presupuestoTomas: presupuestoTomas,
    planDays: safePlanDays,
    // Objetivo interno CON reserva (ver "Reserva de presupuesto para
    // diversidad" en la cabecera del archivo) — SOLO para targetSpend en
    // attemptPlanAtTier, nunca para el techo duro. safeBudget (arriba)
    // sigue siendo `data.budget` sin tocar.
    targetBudget: round2(Math.max(0, safeBudget * (1 - BUDGET_RESERVE_RATIO))),
    cookTime: isFiniteNum(data && data.cookTime) && data.cookTime > 0 ? data.cookTime : 30,
    taste:    safeTaste,
    store:    safeStore
  };

  var safeData = Object.assign({}, data, safeOverrides);

  return { profile: safeProfile, data: safeData };
}

/**
 * Minutos que hay para cocinar UNA toma (2026-10-31). El dueño, el 2026-10-30:
 * «если у кого-то на завтрак есть всего 10 минут, но потом он свободен, то он
 * мог это сказать и уделить больше времени готовке».
 *
 * Con la marca «Distinto tiempo para desayuno, comida y cena»
 * (`cookTimeCadaToma`), los de esa toma en `cookTimePorToma`; sin la marca, o si
 * la toma no tiene los suyos (los snacks: los 61 se hacen en 10 min o menos), el
 * `cookTime` de todo el día. Sin la marca los minutos no cuentan aunque vengan:
 * en «Mis datos» se quedan guardados para cuando se vuelva a marcar. Lo leen
 * igual el `data` del generador, el `dayOptions` de app.js y una entrada de «Mis
 * planes»: los tres llevan esos mismos tres campos.
 *
 * @param {object} opciones - { cookTime, cookTimeCadaToma?, cookTimePorToma? }
 * @param {string} mealKey  - "breakfast"|"lunch"|"dinner"|"snack"|"snack2"
 * @returns {number|null} null si no hay ningún tiempo utilizable
 */
function tiempoDeLaToma(opciones, mealKey) {
  if (!opciones) return null;
  var porToma = opciones.cookTimeCadaToma === true ? opciones.cookTimePorToma : null;
  var suyo = (porToma && typeof porToma === "object") ? porToma[mealKey] : undefined;
  if (isFiniteNum(suyo) && suyo > 0) return suyo;
  return (isFiniteNum(opciones.cookTime) && opciones.cookTime > 0) ? opciones.cookTime : null;
}

/**
 * `data` con los minutos de ESTA toma en `cookTime`, que es lo único que mira
 * pickDish() del tiempo. El mismo objeto si coinciden con los del día.
 */
function _datosDeLaToma(data, mealKey) {
  var min = tiempoDeLaToma(data, mealKey);
  if (min === null || min === data.cookTime) return data;
  return Object.assign({}, data, { cookTime: min });
}

// ── Punto de entrada público ──────────────────────────────────────────────

/**
 * Genera el plan nutricional completo del día. Nunca lanza una excepción.
 *
 * @param {object} profile
 * @param {object} data
 * @returns {{ meals: object[], total: object, report: object }}
 */
function generateDietPlan(profile, data) {
  try {
    return generateDietPlanTiered(profile, data);
  } catch (err) {
    return {
      meals: MEAL_DEFS.map(function (def) {
        return {
          key: def.key, label: def.label, items: [],
          total: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
          spent: 0, prep: 0
        };
      }),
      total: { kcal: 0, protein: 0, carbs: 0, fat: 0, cost: 0, purchaseCost: 0 },
      report: {
        status: "unavailable",
        headline: "No se pudo generar el plan por un error técnico.",
        headlineKey: "ui.plan_titular_error", headlineParams: {},
        tierUsed: null,
        store: null,
        relaxations: [],
        violations: [{ type: "system_error", detail: String(err && err.message || err) }],
        macroDelta: { kcal: 0, protein: 0, carbs: 0, fat: 0 },
        budgetDelta: 0
      }
    };
  }
}

/**
 * Un plan de VARIOS días: una llamada al generador por día, y cada día EVITA
 * los platos de los anteriores.
 *
 * Reportado el 2026-10-07 por el dueño: «мне выдало точно такой же план на 3
 * дня, один в один». Medido sobre el motor, 60 planes de 3 días por celda,
 * hombre 78 kg ganando músculo, presupuesto 8 EUR/día:
 *
 *   2026-09-01  0 planes con los 3 días idénticos, 7,5 platos distintos de 9
 *   2026-09-04  2 de 60
 *   2026-09-08  15 de 60, 4,3 de 9   <- d781b41 "Let a day spend what a
 *               multi-day shop actually shares" sube un 3% el tope diario
 *               de un plan de 3 días: justo lo que hacía falta para que el
 *               puñado de platos más baratos CAIGA siempre dentro del
 *               tope. Cada día lo elegía igual y salía el mismo día tres
 *               veces.
 *
 * Los días solo se diferenciaban por el desempate aleatorio, y a 8 EUR casi
 * no hay entre qué desempatar. La variedad entre días no era una regla, era
 * una suerte.
 *
 * Ahora lo es: `data.avoidDishNames` lleva los platos de los días ya hechos y
 * pickDish() (dish-selector.js) prefiere, ENTRE LOS QUE YA CABEN en el
 * presupuesto de la toma, los que no han salido. No cuesta dinero ni puede
 * romper un tope; si todo lo asequible ya salió, se repite.
 *
 * Desde el 2026-11-06, también `data.principalesDeAyer`: lo principal de cada
 * toma del día anterior (principalesDeLosPlatos), para que la comida de hoy no
 * lleve la misma proteína que la de ayer. Lo que sobra del envase se come
 * igual, pero en otra toma: las lentejas de la comida del día 1 pasan a la
 * cena del día 2. Ver _conVariedad en dish-selector.js.
 *
 * ── Un presupuesto para todo el plan (2026-11-07) ──────────────────────
 * El dueño: «главное чтобы в день выходило столько сколько сказали, а то что
 * первый день может быть 20€ а третий 5€ вообще пофиг». Lo que se cumple es
 * la compra del plan entero, N x presupuesto, con la cuenta de la lista de la
 * compra (compraDeLosDias). Cada día puede comprar lo que queda de ella menos
 * lo apartado para los que faltan (techoDelDiaDelPlan, `data.techoDelDia`, que
 * sanitizeInputs pone como techo del día). El día 1 puede comprar hasta 1,6
 * presupuestos (_diaUnoDeMas): compra envases para los días siguientes, y con
 * ese dinero la proteína mejora mucho. Pero así los días 2 y 3 se quedan con
 * menos y, con 8-10 €, a veces repiten un plato del día 1. Entonces se hace el
 * plan otra vez sin nada de más (cada día su presupuesto y lo que no gastaron
 * los de antes) y se queda el mejor (_esMejorPlanDeDias: que quepa, que no
 * repita, que no se quede corto). Cuántas tomas tiene el día sigue saliendo
 * del techo de siempre (budgetForPlanDays).
 *
 * Antes cada día tenía su techo, x1,03 con 3 días y x1,15 con 7, y la compra
 * del plan se pasaba de N x presupuesto. Medido (3 perfiles; 8, 10, 15 y 25 €),
 * antes -> ahora. 3 días (72 planes, 216 días): se pasan 20 -> 2; platos
 * repetidos entre días 7 -> 2 planes de 96; días por debajo del 90% de la
 * proteína 68 -> 48, de las kcal 50 -> 50; ingrediente en 3+ tomas 36 -> 27.
 * 2 días (48): se pasan 13 -> 1, proteína baja 34 -> 30. 5 días (8-15 €, 27):
 * se pasan 13 -> 2, proteína baja 37 -> 28, kcal bajas 42 -> 40, un plato
 * repetido 0 -> 3. 7 días (10 y 15 €, 18): se pasan 6 -> 0, kcal bajas 15 ->
 * 15, proteína baja 3 -> 11, un plato repetido 0 -> 1. Generar tarda más: el
 * segundo intento sale en 2 de cada 3 planes con 8-10 €, en 1 de cada 3 con
 * 12 € y en ninguno con 15 € o más (con 8 €, de 0,39 a 0,59 s en Node).
 *
 * Se probó y se tiró: el día 1 con 1,6 presupuestos y nada más (la proteína,
 * 68 -> 37, pero los platos repetidos entre días, 7 -> 25 planes de 96; con
 * 0,15 de más, 17); sin nada de más (repetidos 6, pero la proteína igual que
 * antes y, con 7 días, kcal bajas 15 -> 29); reservas fijas más pequeñas (los
 * últimos días sin dinero, días «minimal» 34 -> 53); y sumar lo que compra
 * cada día en vez de la lista (con 7 días cuenta otra vez lo que se pone malo
 * abierto).
 *
 * @param {object} profile
 * @param {object} data           - mismo objeto que generateDietPlan(), con
 *                                  planDays ya puesto por el llamante
 * @param {number} planDays       - de 1 a 7
 * @param {function(object, number)} [alTerminarDia] - se llama con
 *   (día, índice) justo después de generar cada día, antes de mirar sus platos.
 *   js/app.js lo usa para ponerle el horario.
 * @returns {object[]} los días, en orden
 */
function generateDietPlanDays(profile, data, planDays, alTerminarDia) {
  var tenia = data.avoidDishNames;
  var teniaDespensa = data.despensaDelPlan;
  var teniaAyer = data.principalesDeAyer;
  var teniaTecho = data.techoDelDia;
  // El presupuesto es del plan entero (ver «Un presupuesto para todo el plan»).
  var porDia = (typeof data.budget === "number" && isFinite(data.budget) && data.budget > 0) ? data.budget : null;
  var conTecho = porDia !== null && planDays > 1;
  // La despensa real se lee UNA vez: todos los días parten de la misma, y
  // cada uno recibe la que habrá al empezarlo (despensaDelPlan, más abajo).
  // Si el usuario la apagó («sin despensa», 2026-10-30), vacía.
  var plan = {
    profile: profile, data: data, planDays: planDays, alTerminarDia: alTerminarDia, porDia: porDia,
    despensaInicial: teniaDespensa, ayerInicial: teniaAyer,
    despensaReal: _despensaDelMenu(),
    store: (typeof data.store === "string" && typeof PRICE_CATALOGS !== "undefined" && PRICE_CATALOGS[data.store])
      ? data.store : DEFAULT_STORE_ID
  };
  try {
    if (!conTecho) return _diasDelPlan(plan, null);
    // Primero con el día 1 que puede comprar de más. Si los días de después
    // repiten sus platos, también sin nada de más, y el mejor de los dos
    // (_esMejorPlanDeDias).
    var deMas = _diaUnoDeMas(planDays);
    var days = _diasDelPlan(plan, 1 - deMas / (planDays - 1));
    if (deMas > 0 && _platosRepetidosEntreDias(days) > 0) {
      var sinMas = _diasDelPlan(plan, 1);
      if (_esMejorPlanDeDias(sinMas, days, plan)) days = sinMas;
    }
    return days;
  } finally {
    // La lista de platos vistos NO tiene que quedarse en `data`: app.js
    // guarda ese objeto entero en los ajustes del usuario y lo reusa para
    // cambiar una sola comida. La despensa del día, tampoco.
    if (tenia === undefined) delete data.avoidDishNames; else data.avoidDishNames = tenia;
    if (teniaDespensa === undefined) delete data.despensaDelPlan; else data.despensaDelPlan = teniaDespensa;
    if (teniaAyer === undefined) delete data.principalesDeAyer; else data.principalesDeAyer = teniaAyer;
    if (teniaTecho === undefined) delete data.techoDelDia; else data.techoDelDia = teniaTecho;
  }
}

/**
 * Los días de generateDietPlanDays, uno detrás de otro, con `reserva` (en
 * presupuestos por día) apartada para cada día que falta; null, sin techo del
 * plan (un día suelto o sin presupuesto). Deja en `plan.data` lo del último
 * día: generateDietPlanDays lo devuelve a como estaba.
 * @param {object} plan - {profile, data, planDays, alTerminarDia, porDia, despensaReal, store}
 * @param {number|null} reserva
 * @returns {object[]}
 */
function _diasDelPlan(plan, reserva) {
  var data = plan.data;
  var days = [];
  var vistos = [];
  for (var d = 0; d < plan.planDays; d++) {
    data.dayIndex = d;
    data.avoidDishNames = vistos.slice();
    if (d > 0) {
      data.despensaDelPlan = despensaDelPlan(days, plan.store, plan.despensaReal, { raciones: data.racionesCompra }).siguiente;
      data.principalesDeAyer = _principalesPorToma(days[d - 1]);
    } else {
      // El día 1, con lo que traía quien llama (el segundo intento de
      // generateDietPlanDays encuentra aquí lo del último día del primero).
      if (plan.despensaInicial === undefined) delete data.despensaDelPlan; else data.despensaDelPlan = plan.despensaInicial;
      if (plan.ayerInicial === undefined) delete data.principalesDeAyer; else data.principalesDeAyer = plan.ayerInicial;
    }
    if (reserva !== null) {
      var gastado = d > 0 ? compraDeLosDias(days, plan.store, plan.despensaReal) : 0;
      data.techoDelDia = techoDelDiaDelPlan(plan.porDia, plan.planDays, d, gastado, reserva);
    }
    var day = generateDietPlan(plan.profile, data);
    if (typeof plan.alTerminarDia === "function") plan.alTerminarDia(day, d);
    (day.meals || []).forEach(function (m) {
      if (m && m.dishName) vistos.push(m.dishName);
    });
    days.push(day);
  }
  return days;
}

/**
 * Cuántas veces sale un plato que ya salió otro día del plan (el primer día
 * en que sale no cuenta).
 * @param {{meals:object[]}[]} dias
 * @returns {number}
 */
function _platosRepetidosEntreDias(dias) {
  var diaDe = {};
  var repetidos = 0;
  (dias || []).forEach(function (dia, d) {
    var hoy = {};
    ((dia && dia.meals) || []).forEach(function (m) {
      if (!m || !m.dishName || hoy[m.dishName]) return;
      hoy[m.dishName] = true;
      if (diaDe[m.dishName] === undefined) diaDe[m.dishName] = d;
      else repetidos++;
    });
  });
  return repetidos;
}

/**
 * ¿Es `a` mejor plan de varios días que `b`? Primero el que cabe en N x
 * presupuesto; luego el que repite menos platos de un día en otro; y si no,
 * el que se queda menos corto de proteína y de kcal, sumado día a día.
 * @param {object[]} a
 * @param {object[]} b
 * @param {object} plan - el de _diasDelPlan
 * @returns {boolean}
 */
function _esMejorPlanDeDias(a, b, plan) {
  var tope = plan.porDia * plan.planDays + 0.01;
  var cabeA = compraDeLosDias(a, plan.store, plan.despensaReal) <= tope;
  var cabeB = compraDeLosDias(b, plan.store, plan.despensaReal) <= tope;
  if (cabeA !== cabeB) return cabeA;
  var repA = _platosRepetidosEntreDias(a), repB = _platosRepetidosEntreDias(b);
  if (repA !== repB) return repA < repB;
  return _faltaDelPlan(a, plan.profile) < _faltaDelPlan(b, plan.profile);
}

/** Lo que les falta a los días de proteína y de kcal, en fracciones de su objetivo, sumado. */
function _faltaDelPlan(dias, profile) {
  var p = (profile && profile.protein > 0) ? profile.protein : 0;
  var k = (profile && profile.calories > 0) ? profile.calories : 0;
  return (dias || []).reduce(function (suma, dia) {
    var t = (dia && dia.total) || {};
    return suma + (p ? Math.max(0, 1 - (t.protein || 0) / p) : 0) + (k ? Math.max(0, 1 - (t.kcal || 0) / k) : 0);
  }, 0);
}

/**
 * Lo que puede comprar el día `d` (desde 0) de un plan de `n` días: lo que
 * queda de la compra del plan (n x presupuesto, menos lo que compran los días
 * de antes) menos lo que se aparta para los que faltan, `reserva` de un
 * presupuesto por día cada uno.
 * @param {number} porDia - el presupuesto por día que eligió el usuario
 * @param {number} n
 * @param {number} d
 * @param {number} gastado - la compra de los días de antes (compraDeLosDias)
 * @param {number} reserva
 * @returns {number}
 */
function techoDelDiaDelPlan(porDia, n, d, gastado, reserva) {
  return n * porDia - gastado - reserva * porDia * (n - d - 1);
}

/**
 * La compra de esos días juntos, con la misma cuenta que la lista de la
 * compra (computeDayPurchaseCost sobre todas sus tomas, con la despensa de
 * hoy): un envase que rinde varios días se paga una vez. Con 7 días es menos
 * que sumar lo que compra cada día (despensaDelPlan vuelve a comprar lo que
 * se pone malo abierto), y es lo que se ve en la lista.
 * @param {{meals:object[]}[]} dias
 * @param {string} storeId
 * @param {object|null} pantryState - la despensa real (_despensaDelMenu)
 * @returns {number}
 */
function compraDeLosDias(dias, storeId, pantryState) {
  var todas = [];
  (dias || []).forEach(function (dia) { todas = todas.concat((dia && dia.meals) || []); });
  var despensa = (pantryState && typeof projectPantryState === "function") ? projectPantryState(pantryState) : pantryState;
  return computeDayPurchaseCost(todas, storeId, despensa || null).purchaseCost;
}

/**
 * Lo que cada toma de mañana no debe repetir de un día ya hecho:
 * { lunch: {clave: true}, ... } (principalesDeLosPlatos, dish-selector.js).
 * El desayuno, lo del desayuno; cada snack, lo de los dos snacks; la comida y
 * la cena, lo de la comida Y la cena: con solo su misma toma, la cena de ayer
 * volvía en la comida de hoy («Tofu con arroz» y «Tofu salteado con arroz») y
 * la comida de ayer en la cena de hoy («Alubias con claras y brócoli» y
 * «Alubias con claras y tomate»). Sin el selector, vacío.
 * @param {object} day
 * @returns {Object}
 */
function _principalesPorToma(day) {
  var porToma = {};
  if (typeof principalesDeLosPlatos !== "function") return porToma;
  ((day && day.meals) || []).forEach(function (m) {
    if (m && typeof m.key === "string" && typeof m.dishName === "string") porToma[m.key] = principalesDeLosPlatos([m.dishName]);
  });
  var juntos = function (claves) {
    var out = null;
    claves.forEach(function (k) { if (porToma[k]) out = Object.assign(out || {}, porToma[k]); });
    return out;
  };
  var out = {};
  if (porToma.breakfast) out.breakfast = porToma.breakfast;
  var principales = juntos(["lunch", "dinner"]);
  if (principales) { out.lunch = principales; out.dinner = principales; }
  var snacks = juntos(["snack", "snack2"]);
  if (snacks) { out.snack = snacks; out.snack2 = snacks; }
  return out;
}

// ── Lo que sobra de un día sirve a los demás (2026-10-27) ───────────────
// Lo mismo que en «sin cocinar» (no-cook-generator.js, noCookCuentas). Cada
// día se generaba con la despensa de HOY, como si lo que sobra de los
// envases abiertos los días anteriores no existiera, y la misma despensa se
// contaba entera en todos los días. Medido a 4.000 kcal y 3 días: 11-20
// envases abiertos un solo día y 13-23 mil kcal sin comer al acabar.
//
// Ahora el día N se genera con la despensa que habrá al empezarlo: la real
// de hoy, menos lo que se comen los días anteriores, más lo que sobra de
// los envases que compran. Lo que sobra cuesta 0 en el coste marginal, así
// que el selector lo prefiere solo, y en un día corto rellena
// (rellenarConLoPagado). El día 1 sale como siempre.

/**
 * La despensa del plan día a día, como en casa: lo que hay en la real se
 * come primero; lo que falta se compra en envases enteros (la compra es una
 * sola, al principio: `acquiredAt` = el primer día) y el envase se abre el
 * día que se usa. Lo que ya no está bueno ese día (resolveExpiry) no cuenta.
 *
 * @param {{meals:object[]}[]} dias - los días ya hechos, en orden
 * @param {string} storeId
 * @param {object|null} pantryState - la despensa real (getPantryState)
 * @param {{raciones?:number, inicio?:string}} [opts] - `raciones`: cuántas
 *   veces se compra el plan (menú común de una familia); `inicio`: el día 1
 * @returns {{siguiente:object, lotes:object[], inicio:string}}
 *   `siguiente`: la despensa al empezar el día de después del último, con
 *   la forma de getPantryState y por ración (lo que espera el motor).
 *   `lotes`: lo comprado que sobra al acabar, por ingrediente: {key, name,
 *   grams, desde (día en que se compró ese envase), ultimo (último día que
 *   se come), entry}. Si se puede comer un día lo dice loteDelPlanSirve.
 */
function despensaDelPlan(dias, storeId, pantryState, opts) {
  var o = opts || {};
  var store = storeId || DEFAULT_STORE_ID;
  var raciones = (typeof o.raciones === "number" && o.raciones > 0) ? o.raciones : 1;
  var inicio = (typeof o.inicio === "string" && o.inicio) ? o.inicio : new Date().toISOString().slice(0, 10);
  var lista = Array.isArray(dias) ? dias : [];
  var stock = {};
  Object.keys(pantryState || {}).forEach(function (k) {
    var e = pantryState[k];
    if (e && e.grams > 0) stock[k] = Object.assign({}, e);
  });

  function diaISO(d) { return (typeof addDays === "function") ? addDays(inicio, d) : inicio; }

  lista.forEach(function (dia, d) {
    var iso = diaISO(d);
    aggregateMealItems((dia && dia.meals) || []).forEach(function (linea) {
      var k = normalizeIngredientKey(linea.name);
      var g = linea.requiredGrams * raciones;
      if (!(g > 0)) return;
      var e = stock[k];
      var hay = (e && _sigueBueno(e, k, iso)) ? e.grams : 0;
      var falta = g - hay;
      if (falta > 1e-9) {
        var compra = resolvePurchaseCost(linea.name, falta, store);
        var entra = compra.hasFixedPackage ? compra.packagesToBuy * compra.packageSizeG : falta;
        stock[k] = {
          grams: hay + entra - g, displayName: linea.name, updatedAt: null,
          acquiredAt: inicio, openedAt: iso, expiresAt: null, storage: (e && e.storage) || null,
          delPlan: true, desde: d, ultimo: d
        };
      } else {
        e.grams = hay - g;
        if (!e.openedAt) e.openedAt = iso;
        e.ultimo = d;
      }
      if (!(stock[k].grams > 0.5)) delete stock[k];
    });
  });

  var siguienteISO = diaISO(lista.length);
  var siguiente = {};
  var lotes = [];
  Object.keys(stock).forEach(function (k) {
    var e = stock[k];
    if (_sigueBueno(e, k, siguienteISO)) {
      siguiente[k] = {
        grams: e.grams / raciones, displayName: e.displayName, updatedAt: e.updatedAt || null,
        acquiredAt: e.acquiredAt || null, openedAt: e.openedAt || null,
        expiresAt: e.expiresAt || null, storage: e.storage || null
      };
    }
    if (e.delPlan && e.grams >= 1) {
      lotes.push({ key: k, name: e.displayName, grams: e.grams, desde: e.desde, ultimo: e.ultimo, entry: e });
    }
  });
  return { siguiente: siguiente, lotes: lotes, inicio: inicio };
}

/** ¿Sigue buena esta entrada de despensa ese día? Sin expiry.js, siempre. */
function _sigueBueno(entry, key, iso) {
  if (!entry || !(entry.grams > 0)) return false;
  return typeof resolveExpiry !== "function" || resolveExpiry(entry, key, iso).tier !== "caducado";
}

/**
 * ¿Se puede comer el día `d` lo que sobra de este lote (despensaDelPlan)?
 * Sí si ya está comprado y abierto, y bueno ese día. Y también antes de que
 * el menú lo abra (la compra es una sola, al principio), si abrirlo ese día
 * no deja malo lo que el menú come de él después.
 * @param {object} lote
 * @param {number} d - día del plan, desde 0
 * @param {string} inicio - el día 1 (`inicio` de despensaDelPlan)
 * @returns {boolean}
 */
function loteDelPlanSirve(lote, d, inicio) {
  if (!lote || !(lote.grams >= 1) || !lote.entry) return false;
  var iso = (typeof addDays === "function") ? addDays(inicio, d) : inicio;
  if (lote.desde <= d) return _sigueBueno(lote.entry, lote.key, iso);
  var abierto = Object.assign({}, lote.entry, { openedAt: iso });
  var ultimoISO = (typeof addDays === "function") ? addDays(inicio, lote.ultimo) : iso;
  return _sigueBueno(abierto, lote.key, iso) && _sigueBueno(abierto, lote.key, ultimoISO);
}

/**
 * La despensa con que se planifica: la de pantry.js (vacía si el usuario pidió
 * el menú sin despensa, despensaParaElMenu), o null sin pantry.js.
 * @returns {object|null}
 */
function _despensaDelMenu() {
  if (typeof despensaParaElMenu === "function") return despensaParaElMenu();
  return (typeof getPantryState === "function") ? getPantryState() : null;
}

/**
 * La despensa al empezar el día `d` de un plan ya hecho: la real, y desde el
 * día 2 lo que dejan los anteriores. Para «Cambiar» un plato y rehacer un día.
 * @param {{meals:object[]}[]} dias
 * @param {number} d
 * @param {string} storeId
 * @param {{raciones?:number}} [opts]
 * @returns {object|null}
 */
function despensaParaElDia(dias, d, storeId, opts) {
  var real = _despensaDelMenu();
  if (!(d > 0) || !Array.isArray(dias)) return real;
  return despensaDelPlan(dias.slice(0, d), storeId, real, opts).siguiente;
}

// ── Búsqueda en niveles de relajación (tiempo/sabor/tope-25%, NO presupuesto) ─

/**
 * Intenta generar un plan completo en niveles de relajación crecientes de
 * tiempo/sabor/tope-25%. El presupuesto (coste de COMPRA real, ver
 * cabecera del archivo) se aplica igual de estricto en TODOS los niveles
 * — lo único que cambia entre niveles es cuánta flexibilidad de
 * tiempo/sabor tiene la cascada de selección para encontrar un plato que
 * cuadre.
 *
 * @param {object} profile
 * @param {object} data
 * @returns {{ meals, total, report }}
 */
function generateDietPlanTiered(profile, data) {
  var sanitized = sanitizeInputs(profile, data);
  profile = sanitized.profile;
  data    = sanitized.data;

  // Se lee UNA sola vez por generación (no en cada intento de tier, no en
  // cada iteración del recorte de presupuesto) — la despensa no cambia a
  // media generación, así que reutilizar el mismo snapshot evita releer
  // localStorage decenas de veces y garantiza que todos los tiers se
  // comparan contra el MISMO estado de despensa. null si pantry.js no
  // está cargado -- computeDayPurchaseCost() ya sabe degradar con
  // seguridad a "sin despensa" en ese caso.
  var pantryState = _despensaDelMenu();
  // En un plan de varios días, el día 2+ trae la despensa que habrá al
  // empezarlo, con lo que sobra de los anteriores (despensaDelPlan).
  if (data && data.despensaDelPlan && typeof data.despensaDelPlan === "object") {
    pantryState = data.despensaDelPlan;
  }

  // Proyecta la despensa al día que se planifica (2026-08-25). Dos cosas
  // a la vez, y la primera es un arreglo, no una función nueva:
  //
  //   1. Lo ya CADUCADO deja de descontar del coste de compra. Antes sí
  //      descontaba: unas zanahorias caducadas en enero dejaban el día en
  //      0,00 € en vez de 1,70 € (medido). Ver projectPantryState().
  //   2. Si `data.targetDate` pide un día futuro, se descuenta solo lo que
  //      seguirá bueno ESE día -- la leche que caduca el jueves no puede
  //      "ahorrar" en el plan del sábado.
  //
  // Se filtra aquí, en el único sitio donde entra la despensa, para no
  // acoplar budget.js/pricing.js a la caducidad.
  // Día para el que se planifica. En un plan de varios días el día N no es
  // hoy: lo que corre prisa HOY no tiene por qué correrla el día 5, y al
  // revés, algo que hoy aún sirve puede haber caducado para entonces.
  //
  // Antes esto se quedaba SIEMPRE en undefined porque `targetDate` no lo
  // ponía nadie (2026-09-04), así que los 7 días de un plan semanal se
  // puntuaban todos contra la despensa de hoy. Se deriva de `dayIndex`,
  // que app.js ya rellena día a día.
  var planISO = (data && typeof data.targetDate === "string" && data.targetDate)
    ? data.targetDate
    : null;
  if (!planISO && typeof addDays === "function") {
    var diaN = (data && typeof data.dayIndex === "number" && data.dayIndex > 0)
      ? data.dayIndex : 0;
    planISO = addDays(new Date().toISOString().slice(0, 10), diaN);
  }
  // Viaja dentro de `data` -- que aquí ya es la copia de sanitizeInputs, no
  // el objeto del llamante -- porque es exactamente como ya viajan planDays
  // y dayIndex hasta pickDish().
  if (data) data.planISO = planISO;

  if (typeof projectPantryState === "function") {
    pantryState = projectPantryState(pantryState, planISO);
  }

  var bestAttempt = null;
  var bestScore   = -Infinity;

  for (var tier = 0; tier <= MAX_RELAXATION_TIER; tier++) {
    var attempt = attemptPlanAtTier(profile, data, tier, pantryState);
    var score   = scorePlan(attempt, profile, data);

    if (score > bestScore) {
      bestScore   = score;
      bestAttempt = attempt;
    }

    if (attempt.violations.length === 0) {
      break; // ya respeta todo lo pedido; relajar más solo podría empeorarlo
    }
  }

  var report = buildCompromiseReport(bestAttempt, profile, data);
  return { meals: bestAttempt.meals, total: bestAttempt.total, report: report };
}

/**
 * Cuánto corrige cada toma lo que se desviaron las anteriores (0 = nada,
 * cada toma su parte fija; 1 = todo lo que falta, repartido entre las que
 * quedan). Y entre qué múltiplos de su parte fija se queda el objetivo de
 * una toma, para que un desayuno muy desviado no deje la cena en nada.
 */
var CORRECCION_ENTRE_TOMAS = 0.6;
/** Lo proteico y el hidrato de cada plato a la medida de la toma (repartirPorMacros, dish-selector.js). */
var REPARTO_POR_MACROS = true;
var OBJETIVO_TOMA_MIN = 0.5;
var OBJETIVO_TOMA_MAX = 1.6;

/**
 * Objetivo de macros de una toma (2026-12-16). Antes era siempre su parte
 * fija del día (perfil x ratio), y lo que se desviaba una toma no lo
 * corregía nadie: un desayuno de pan y fruta dejaba el día con hidratos de
 * más aunque la comida y la cena pudieran compensarlo. Ahora mezcla esa
 * parte fija con lo que de verdad falta del día, repartido entre las tomas
 * que quedan por elegir.
 *
 * @param {object} profile - calories, protein, carbs, fats
 * @param {number} ratio - parte del día de esta toma
 * @param {number} ratioTotal - suma de las partes de todas las tomas del día
 * @param {number} ratioRestante - suma de las partes de esta toma y las siguientes
 * @param {{kcal,protein,carbs,fat}} llevado - lo que suman las tomas ya elegidas
 * @returns {{kcal,protein,carbs,fat}}
 */
function objetivoDeLaToma(profile, ratio, ratioTotal, ratioRestante, llevado) {
  var dia = { kcal: profile.calories, protein: profile.protein, carbs: profile.carbs, fat: profile.fats };
  var parte = ratio / (ratioTotal || 1);
  var cuota = ratioRestante > 0 ? ratio / ratioRestante : 1;
  var objetivo = {};
  Object.keys(dia).forEach(function (k) {
    var total = isFiniteNum(dia[k]) ? dia[k] : 0;
    // La parte fija de siempre: perfil x ratio (las partes de MEAL_DEFS suman 1).
    var fija = total * ratio;
    var lleva = (llevado && isFiniteNum(llevado[k])) ? llevado[k] : 0;
    var falta = Math.max(0, total - lleva) * cuota;
    var mezcla = fija + CORRECCION_ENTRE_TOMAS * (falta - fija);
    var base = total * parte;
    objetivo[k] = Math.min(Math.max(mezcla, base * OBJETIVO_TOMA_MIN), Math.max(base, fija) * OBJETIVO_TOMA_MAX);
  });
  return objetivo;
}

/**
 * Construye y evalúa un plan candidato completo para un nivel de
 * relajación de tiempo/sabor/tope-25% dado, con asignación de presupuesto
 * DINÁMICA entre tomas (ver allocateMealCap).
 *
 * @param {object} profile
 * @param {object} data
 * @param {number} tier
 * @param {object|null} pantryState - snapshot de getPantryState(), o null
 * @returns {{ meals, total, violations, tier, simplifiedCategories }}
 */
function attemptPlanAtTier(profile, data, tier, pantryState) {
  var usedState = { usedNames: [], usedProts: [], usedTastes: [] };
  var placeholderInfo = [];
  var simplifiedCategories = [];
  var store = data.store;

  // Gramos ya comprometidos a comprar hoy, por ingrediente normalizado —
  // acumulador de ESTE intento (un tier), se reinicia en cada llamada a
  // attemptPlanAtTier (ver cabecera de js/core/budget.js). Es lo que deja
  // que la toma 2 vea que la toma 1 ya "pagó" el paquete de un ingrediente
  // compartido, y que su coste de compra MARGINAL sea 0 si el mismo
  // paquete todavía cubre lo que hace falta.
  var committedGrams = {};

  // Coste mínimo ABSOLUTO de COMPRA (ración reducida al mínimo,
  // MIN_PORTION_SCALE, sin despensa ni comprometidos — ver cabecera de
  // estimateAbsoluteMinPurchaseCost en dish-selector.js) de cada
  // categoría — usado para reservar presupuesto a las tomas siguientes
  // mientras se recorre el día.
  //
  // Por qué el mínimo ABSOLUTO y no el "normal": si se reservara con el
  // coste a ración normal, una toma que se procesa antes (desayuno) podría
  // quedarse sin margen aunque el día entero SÍ fuera viable, porque la
  // reserva asumiría que las tomas siguientes nunca se simplifican. Usando
  // el mínimo absoluto, se cumple por inducción que si
  // `data.budget >= minPossibleDayCost` (suma de mínimos absolutos de las
  // 4 tomas), entonces CADA toma recibe un mealCap >= su propio mínimo
  // absoluto — así el mensaje de inviabilidad y el comportamiento real de
  // la cascada nunca se contradicen entre sí.
  var mealDefs = mealDefsForBudget(isFiniteNum(data.presupuestoTomas) ? data.presupuestoTomas : data.budget, profile);

  var minCostByCategory = {};
  mealDefs.forEach(function (def) {
    minCostByCategory[def.category] = estimateAbsoluteMinPurchaseCost(def.category, store);
  });

  var remainingBudget = data.budget;
  // Lo que llevan las tomas ya elegidas hoy: la siguiente apunta a lo que
  // falta (objetivoDeLaToma), no a su parte fija del día.
  var llevado = { kcal: 0, protein: 0, carbs: 0, fat: 0 };
  var ratioTotal = mealDefs.reduce(function (s, d) { return s + d.ratio; }, 0) || 1;

  var meals = mealDefs.map(function (def, index) {
    var ratioRestante = mealDefs.slice(index).reduce(function (s, d) { return s + d.ratio; }, 0);
    var target = objetivoDeLaToma(profile, def.ratio, ratioTotal, ratioRestante, llevado);

    var reserveForRest = mealDefs.slice(index + 1).reduce(function (sum, d) {
      return sum + minCostByCategory[d.category];
    }, 0);
    // mealCap (techo duro de ESTA toma) sigue anclado a remainingBudget,
    // que a su vez arranca en data.budget SIN reserva -- nunca se reduce
    // lo que de verdad se puede gastar. Solo targetSpend (cuota
    // ORIENTATIVA, ver "Reserva de presupuesto para diversidad" en la
    // cabecera) usa data.targetBudget -- deja margen real entre lo que
    // pickDish() intenta alcanzar y lo que puede alcanzar como máximo.
    var hardCap = Math.max(0, round2(remainingBudget - reserveForRest));

    // ── Reparto por turnos (secuencial) -- ver "Reparto secuencial del
    // presupuesto" en la cabecera del archivo. hardCap (arriba) sigue
    // siendo el único techo de FACTIBILIDAD -- nunca se supera. fairShareCap
    // reduce ADEMÁS ese techo para tomas tempranas, reservando una porción
    // proporcional (por ratio calórico) del margen que sobra por encima de
    // los mínimos absolutos de TODO lo que queda (esta toma incluida) para
    // que no lo agote una toma anterior por simple orden de llegada.
    var remainingMinCost = minCostByCategory[def.category] + reserveForRest;
    var remainingSlack = Math.max(0, round2(remainingBudget - remainingMinCost));
    var remainingRatioSum = mealDefs.slice(index).reduce(function (sum, d) { return sum + d.ratio; }, 0);
    var fairShareCap = round2(minCostByCategory[def.category] + remainingSlack * (def.ratio / remainingRatioSum));
    // blendedCap interpola entre hardCap (0% de recorte) y fairShareCap
    // (100%, el recorte proporcional completo) -- ver
    // SEQUENCING_BLEND_RATIO en la cabecera para el motivo del 50%. Es una
    // combinación convexa de dos valores que ya son ambos >=
    // minCostByCategory cuando el día es factible en conjunto, así que
    // blendedCap hereda esa misma garantía sin comprobación extra.
    var blendedCap = round2(hardCap - SEQUENCING_BLEND_RATIO * (hardCap - fairShareCap));
    var mealCap = Math.max(0, Math.min(hardCap, blendedCap));

    var targetSpend = round2(data.targetBudget * def.ratio);

    // Con el factor del tope (2026-11-06): el coste se estima a la escala que de verdad se sirve.
    // Y la toma (tomaKey), para no repetir lo principal de esta misma toma ayer (_conVariedad).
    var datosToma = Object.assign({}, _datosDeLaToma(data, def.key), { factorTope: factorDeTopes(profile.calories), tomaKey: def.key });
    var pick = pickDish(def.category, datosToma, usedState, tier, mealCap, target, store, targetSpend, committedGrams, pantryState);

    var dish, scaleFactor;
    if (pick.dish) {
      dish = pick.dish;
      scaleFactor = pick.scaleFactor;
      if (pick.simplified) simplifiedCategories.push(def.category);
    } else {
      dish = buildPlaceholderDish(def.category);
      scaleFactor = 1;
      placeholderInfo.push({ category: def.category, reason: pick.reason, minPossibleCost: pick.minPossibleCost, mealCap: mealCap });
    }

    // Reparto por macros solo con un plato de verdad a su ración: uno
    // encogido por dinero (simplified) ya va al mínimo que cabe.
    var meal = buildMealFromDish(dish, def.key, def.label, target, store, scaleFactor,
      { reparto: !!pick.dish && !pick.simplified && REPARTO_POR_MACROS });

    // Coste de compra MARGINAL real de esta toma, medido con lo ya
    // comprometido ANTES de sumar esta toma — luego se compromete (para
    // que la SIGUIENTE toma vea el estado actualizado) y se descuenta del
    // presupuesto restante. remainingBudget ahora sigue dinero de COMPRA
    // marginal, no usageCost (meal.spent) como antes de este rediseño.
    var marginalSpend = estimateItemsMarginalPurchaseCost(meal.items, committedGrams, store, pantryState);
    addItemsToPurchaseState(committedGrams, meal.items);
    remainingBudget = round2(remainingBudget - marginalSpend);
    llevado.kcal += meal.total.kcal || 0;
    llevado.protein += meal.total.protein || 0;
    llevado.carbs += meal.total.carbs || 0;
    llevado.fat += meal.total.fat || 0;
    return meal;
  });

  var roughTotal = sumMeals(meals);
  var tierDef    = RELAXATION_TIERS[tier];

  enforce25PercentRule(meals, roughTotal.kcal || profile.calories, tierDef.cap25);

  var total = rebalancePlan(meals, profile);

  // El rebalanceo puede reintroducir una violación del tope del 25% Y
  // puede hacer crecer el coste (aumenta ítems para cubrir proteína/
  // calorías sin mirar el precio). El cap25 se corrige AQUÍ, después del
  // rebalanceo; el presupuesto se hace cumplir sobre el coste de COMPRA
  // real agregado del día (ver cabecera del archivo), nunca subiendo el
  // presupuesto — solo recortando.
  enforce25PercentRule(meals, total.kcal || profile.calories, tierDef.cap25);
  var purchaseResult = enforcePurchaseBudgetCap(meals, data.budget, store, pantryState);
  total = purchaseResult.total;
  total.purchaseCost = purchaseResult.purchase.purchaseCost;

  // "Con lógica, no solo con matemáticas" (bug real, 2026-08-26): el
  // usuario recibió un plan con 1020 g de patata Y la instrucción de
  // comprar DOS bolsas de 1 kg. Dos defectos distintos, se corrigen aquí
  // en un orden deliberado (ver applyPortionSanity).
  var sanity = applyPortionSanity(meals, store, profile.calories);
  if (sanity.changed) {
    total = sumMeals(meals);
    var repricedPurchase = computeDayPurchaseCost(meals, store, pantryState);
    total.purchaseCost = repricedPurchase.purchaseCost;
    total.cost = repricedPurchase.usageCost;
  }

  // ── Raciones que se pueden servir (2026-09-13) ────────────────────────
  // Último paso que toca gramos, y va DENTRO del intento, no fuera.
  //
  // ── POR QUÉ AQUÍ, que es lo contrario de lo que parece ──────────────
  // Se probó sacarlo fuera del bucle de tiers, para redondear solo al plan
  // ganador y no perturbar la selección. Suena mejor y MIDE PEOR, en los
  // tres perfiles a la vez (200 semillas, días con violación):
  //
  //     dentro del bucle    corte 21,5%   recomp  6,0%   volumen 4,0%
  //     fuera del bucle     corte 23,5%   recomp 10,0%   volumen 6,0%
  //
  // El motivo es que ahí arriba hay un `if (attempt.violations.length === 0)
  // break` y una escalera de relajación. Si redondear saca el día de
  // tolerancia, el bucle NO corta, sube de tier y busca otro plan que
  // aguante el redondeo. Fuera del bucle esa reacción no existe: se redondea
  // un plan ya cerrado y lo que se rompa, roto se queda.
  //
  // O sea que el bucle no era un estorbo que perturbaba la medición, era la
  // red que absorbe el redondeo -- justo para lo que existe la escalera.
  //
  // Y ANTES de verifyPlanFeasibility, para que el informe juzgue el plan que
  // el usuario va a ver y no uno que ya no existe (§7.10).
  var raciones = applyServingQuantization(meals, store);
  if (raciones.changed) {
    // El techo de compra primero y las garantías de applyPortionSanity
    // DESPUÉS: los dos recortan, pero recortar por dinero puede dejar un
    // ingrediente justo por encima del borde de un envase, y entonces nadie
    // volvería a mirarlo. Al revés no pasa -- restoreServingInvariants solo
    // baja, y bajar nunca encarece.
    enforceBudgetInServings(meals, data.budget, store, pantryState);
    restoreServingInvariants(meals, store, total.kcal);
    total = sumMeals(meals);
    var compraTrasRaciones = computeDayPurchaseCost(meals, store, pantryState);
    total.purchaseCost = compraTrasRaciones.purchaseCost;
    total.cost = compraTrasRaciones.usageCost;
  }

  // ── Lo ya pagado rellena un día corto (2026-10-27) ─────────────────────
  // Solo en planes de varios días (generateDietPlanDays): ahí lo que sobra
  // de un envase lo come otro día o se queda en la despensa sin plan. Un
  // plan de un día sale exactamente como antes, y los golden-master con él.
  // Va DESPUÉS de las raciones: sube de ración entera en ración entera, así
  // que no hay que volver a redondear nada.
  if (data.planDays > 1) {
    var relleno = rellenarConLoPagado(meals, profile.calories, store, pantryState);
    if (relleno.changed) {
      total = sumMeals(meals);
      var compraTrasRelleno = computeDayPurchaseCost(meals, store, pantryState);
      total.purchaseCost = compraTrasRelleno.purchaseCost;
      total.cost = compraTrasRelleno.usageCost;
    }
  }

  // ── Lo que se come de una vez; lo que falte, con acompañamiento (2026-11-06) ──
  // Último paso que toca gramos, antes de que el informe juzgue el plan (§7.10)
  // y DENTRO del intento, por lo mismo que las raciones: si el día queda fuera
  // de tolerancia, la escalera de relajación busca otro.
  var topados = aplicarTopesPorToma(meals, store, profile.calories);
  // Bajar gramos puede dejar un ingrediente justo pasado del borde de un
  // envase (501 g con envases de 125): los bordes, otra vez.
  if (topados) applyPortionSanity(meals, store, profile.calories);
  var guarniciones = anadirGuarniciones(meals, profile.calories, store, pantryState, data.budget, profile.protein, profile.carbs);
  // Y el reparto: hidratos de más con proteína de menos (2026-12-16).
  var cambiados = cambiarHidratosPorProteina(meals, profile, store, pantryState, data.budget);
  if (topados || guarniciones.changed || cambiados) {
    total = sumMeals(meals);
    var compraFinal = computeDayPurchaseCost(meals, store, pantryState);
    total.purchaseCost = compraFinal.purchaseCost;
    total.cost = compraFinal.usageCost;
  }

  var violations = verifyPlanFeasibility(meals, total, profile, data);

  placeholderInfo.forEach(function (p) {
    if (p.reason === "no_dishes_in_category") {
      violations.push({ type: "data_unavailable", category: p.category });
    } else {
      violations.push({ type: "budget_infeasible", category: p.category, mealCap: p.mealCap, minPossibleCost: p.minPossibleCost });
    }
  });
  simplifiedCategories.forEach(function (category) {
    violations.push({ type: "menu_simplified", category: category });
  });

  return {
    meals: meals, total: total, violations: violations, tier: tier,
    simplifiedCategories: simplifiedCategories, budgetTrims: purchaseResult.trims,
    portionSanity: sanity
  };
}

/**
 * Cordura de porciones: dos arreglos sobre el plato ya montado.
 *
 * ── El bug real que lo motiva (2026-08-26) ──────────────────────────────
 * El usuario generó un plan y le dijo que comiera 1020 g de patata en un
 * día, y que comprase DOS bolsas de 1 kg para conseguirlo. Sus palabras:
 * "deberíamos crear los planes no solo con matemáticas, también con
 * lógica". Tenía razón, y son DOS defectos independientes:
 *
 *   (a) NADA acotaba cuánto de un mismo ingrediente cabe en un día.
 *       Escalar hasta MAX_PORTION_SCALE y repetir ingrediente entre
 *       comidas se compone sin techo. Medido: 822 g de batata, 671 g de
 *       quinoa, 663 g de pasta en planes generados.
 *   (b) Pasarse de un envase por poco disparaba Math.ceil y añadía un
 *       paquete ENTERO. Medido: 409 g pedidos con bolsas de 400 g ->
 *       comprar 800 g para comer 409 g, con la segunda bolsa al 2,3%.
 *
 * ── El ORDEN importa y es deliberado: primero (a), después (b) ──────────
 * Recortar por cordura BAJA los gramos, y eso puede devolver el
 * ingrediente por debajo del borde del envase, dejando el recorte (b)
 * innecesario. Al revés —ajustar al envase y luego capar— se acabaría por
 * debajo del borde igualmente, habiendo hecho el trabajo dos veces y sin
 * quedar ni en el borde ni en el tope. Cap primero converge.
 *
 * ── El tope NO son 81 números a mano ────────────────────────────────────
 * Es PORTION_CAP_MULTIPLIER x la mayor ración CURADA de ese ingrediente en
 * dishes.js. Esas 334 entradas ya son porciones validadas por una persona,
 * así que el techo sale del dato y se reajusta solo si cambia el catálogo.
 * 2.5x permite que un ingrediente aparezca en dos comidas del día con
 * holgura; más allá es el bug de composición.
 *
 * Medido sobre 60 planes sembrados, antes -> después:
 *   peor ración de un día      1097 g -> 625 g  (la queja era 1020 g)
 *   ingrediente-días >500 g    36/650 -> 9/650
 *   violaciones de macros      10     -> 6
 *   kcal medias vs objetivo    -4,8%  -> -3,7%
 *   paquetes abiertos al <20%  30     -> 0
 * Es un primer corte conservador, revisable con uso real.
 *
 * @param {object[]} meals
 * @param {string} storeId
 * @param {number} targetKcal - objetivo diario, para compensar el recorte
 * @returns {{changed:boolean, capped:object[], trimmed:object[], compensated:number}}
 */
function applyPortionSanity(meals, storeId, targetKcal) {
  var result = { changed: false, capped: [], trimmed: [], compensated: 0 };
  if (!meals || !meals.length) return result;

  // ── (a) Tope de porción diaria ────────────────────────────────────────
  var caps = getCuratedPortionCaps();
  var totals = sumIngredientGrams(meals);

  Object.keys(totals).forEach(function (name) {
    var cap = caps[name];
    if (!cap || totals[name] <= cap) return;

    scaleIngredientAcrossMeals(meals, name, cap / totals[name], Math.floor(cap));
    result.capped.push({ name: name, from: Math.round(totals[name]), to: Math.round(cap) });
    result.changed = true;
  });

  // ── (a2) Compensar lo que el tope se ha llevado ───────────────────────
  // SIN esto el tope es un recorte a secas: medido sobre 60 planes, la
  // media caía a -8,8% de las kcal objetivo y 14 planes acababan con
  // violación `calories`. Honesto, pero un plan que no alimenta no sirve.
  // Se devuelven las kcal a ingredientes que TIENEN holgura bajo su propio
  // tope, así que compensar no puede reintroducir el bug (a).
  if (result.changed) {
    result.compensated = compensateCappedCalories(meals, targetKcal, caps);
  }

  // ── (b) Ajuste al borde de envase ─────────────────────────────────────
  // Recalculado DESPUÉS del tope y de la compensación: los gramos han
  // cambiado dos veces, y es el número final el que decide el envase.
  totals = sumIngredientGrams(meals);

  Object.keys(totals).forEach(function (name) {
    var pkg = (typeof resolvePackageInfo === "function") ? resolvePackageInfo(name, storeId) : null;
    if (!pkg || !pkg.packageSizeG) return;

    var size = pkg.packageSizeG;
    var need = totals[name];
    var packs = Math.ceil(need / size);
    if (packs < 2) return;

    // Cuánto se usa del ÚLTIMO paquete abierto.
    var overshoot = need - (packs - 1) * size;
    if (overshoot > size * PACKAGE_TRIM_RATIO) return;

    var target = (packs - 1) * size;
    scaleIngredientAcrossMeals(meals, name, target / need, target);
    result.trimmed.push({ name: name, from: Math.round(need), to: target, packagesSaved: 1 });
    result.changed = true;
  });

  if (result.changed) {
    meals.forEach(function (meal) { meal.total = getMealTotals(meal); });
  }

  return result;
}

/**
 * Redondea cada fila del plan a una ración que se puede servir de verdad:
 * yogures enteros, latas enteras, medio plátano, un cuarto de bote.
 *
 * ── POR QUÉ AQUÍ Y NO AL PINTAR ─────────────────────────────────────────
 * Porque si solo se redondeara al pintar, la pantalla diría "4 yogures" al
 * lado de unas kcal y un precio calculados sobre 568 g. Dos respuestas a
 * "¿cuánto es esto?", y la que manda sería la que el usuario no ve.
 * Cuantizando aquí, los gramos redondeados SON los gramos, y todo lo que
 * viene después -- macros, coste, informe, despensa, lista de la compra --
 * habla de la misma comida.
 *
 * ── LO QUE CUESTA, MEDIDO ANTES DE ESCRIBIR ESTO ────────────────────────
 * Redondear mueve las kcal del día, y la pregunta era cuánto. Sobre 100
 * semillas x 3 perfiles, con las unidades de `js/data/servings.js`:
 *
 *     corte    +0,6%      recomp   -0,1%      volumen  -0,2%
 *
 * Se cancelan solas porque un día tiene ~12 filas y unas suben y otras
 * bajan. NO fue así en el primer intento: usando el ENVASE como unidad
 * para lo seco ("1/4 de caja de avena" = 200 g) salía +9,3% / +11,6% /
 * +7,0%, y la avena sola era el 46% del exceso. El número de arriba
 * depende de que las unidades sigan siendo del tamaño de una ración; si
 * alguien añade una y el día se desplaza, esa es la causa.
 *
 * Es POR FILA y no por ingrediente-del-día a propósito: lo que el usuario
 * sirve es "4 yogures EN ESTA TOMA". Sumar el día y repartir después
 * devolvería cantidades partidas a cada toma, que es justo lo que se
 * intenta quitar.
 *
 * ── LO QUE SE PROBÓ PARA COMPENSAR Y SALIÓ PEOR ─────────────────────────
 * Redondear cada fila por su cuenta es insesgado pero RUIDOSO, y se midió
 * que el ruido hace daño: en corte la proteína media SUBÍA (131,8 -> 132,5)
 * y aun así las violaciones de proteína pasaban de 24 a 33 — la firma de
 * §7.9, ensanchar la distribución en vez de desplazarla.
 *
 * Así que se escribió un compensador: cada ración tiene dos redondeos
 * legales, y en vez de coger siempre el más cercano, elegía el lado que
 * acercaba el día entero a lo que el motor había calculado antes de
 * redondear. Movía raciones enteras, así que nada dejaba de ser servible.
 * Suena bien y era la propuesta del propio usuario ("se compensa donde se
 * pueda").
 *
 * **Medido con 200 semillas, era PEOR en los tres perfiles:**
 *
 *     días con violación      corte    recomp   volumen
 *       con compensador       20,0%     8,5%      5,0%
 *       sin compensador       19,5%     6,0%      4,5%
 *
 * Media punto, dos y medio, media. Ninguna diferencia pasa el ruido de 3,5
 * puntos por separado, pero **las tres apuntan al mismo lado**, y eso sí es
 * señal (§7.8 bis: vale el efecto que se repite, no el que sale grande una
 * vez). El motivo, al mirarlo: perseguía kcal y proteína sin mirar precio
 * ni el tope del 25%, así que devolvía la presión que el recorte de
 * presupuesto tenía luego que deshacer.
 *
 * Se borró. Queda escrito porque la idea es tentadora y volverá a
 * proponerse.
 *
 * @param {object[]} meals
 * @returns {{changed: boolean, adjusted: object[]}}
 */
function applyServingQuantization(meals, storeId) {
  var result = { changed: false, adjusted: [] };
  if (!meals || !meals.length) return result;

  // Si js/core/servings.js no está cargado, el plan sale en gramos: el
  // comportamiento de siempre. `tests/servings.test.js` comprueba que sí
  // lo está, porque degradar en silencio es cómodo y es cómo se publican
  // los fallos que nadie ve (HANDOFF §7.15).
  if (typeof resolveServingUnit !== "function") return result;

  meals.forEach(function (meal) {
    (meal.items || []).forEach(function (item) {
      var unit = resolveServingUnit(item.name, storeId, item.papel);
      if (!unit || !(unit.g > 0) || !(item.grams > 0)) return;

      var destino = Math.round(quantizeServingCount(item.grams / unit.g, unit.split) * unit.g);
      if (destino <= 0 || destino === item.grams) return;

      // El factor se saca de los gramos REDONDEADOS, no del destino
      // exacto: así los macros describen la cantidad que se enseña, no una
      // fracción de gramo que nadie va a servir.
      var factor = destino / item.grams;
      result.adjusted.push({ name: item.name, from: item.grams, to: destino });

      item.grams   = destino;
      item.kcal    = round1(item.kcal    * factor);
      item.protein = round1(item.protein * factor);
      item.carbs   = round1(item.carbs   * factor);
      item.fat     = round1(item.fat     * factor);
      item.cost    = round2(item.cost    * factor);
      result.changed = true;
    });
  });

  if (result.changed) {
    meals.forEach(function (meal) { meal.total = getMealTotals(meal); });
  }

  return result;
}


/**
 * Baja las filas de UN ingrediente, de paso de ración en paso de ración,
 * hasta que su total del día no pase de `targetG`.
 *
 * Empieza por la fila más grande: es la que más sobra y la que menos se
 * nota al recortarla. Nunca deja una fila por debajo de una ración -- un
 * ingrediente de la receta que desaparece no es un plato más barato, es
 * otro plato.
 *
 * @param {object[]} meals
 * @param {string} name
 * @param {number} targetG
 * @returns {number} pasos quitados
 */
function trimIngredientToServings(meals, name, targetG, storeId) {
  var filas = [];
  meals.forEach(function (meal) {
    (meal.items || []).forEach(function (item) {
      if (item.name !== name) return;
      var unit = resolveServingUnit(item.name, storeId, item.papel);
      if (!unit || !(unit.g > 0)) return;
      filas.push({ item: item });
    });
  });
  if (!filas.length) return 0;

  var total = filas.reduce(function (a, f) { return a + f.item.grams; }, 0);
  var pasos = 0;

  while (total > targetG && pasos < MAX_RECORTES_RACION * 2) {
    filas.sort(function (a, b) { return b.item.grams - a.item.grams; });
    // La ración anterior la dice la rejilla (`previousServingGrams`), no una
    // resta: en modo "cuarto" conviven cuartos y tercios y restar un paso
    // fijo produce cantidades que no existen (333 g de un bote de 400).
    var f = null, anterior = null;
    for (var i = 0; i < filas.length; i++) {
      var cand = previousServingGrams(filas[i].item.grams, filas[i].item.name, storeId, filas[i].item.papel);
      if (cand !== null) { f = filas[i]; anterior = cand; break; }
    }
    if (!f) break;

    var destino = Math.round(anterior);
    var factor = destino / f.item.grams;
    f.item.kcal    = round1(f.item.kcal    * factor);
    f.item.protein = round1(f.item.protein * factor);
    f.item.carbs   = round1(f.item.carbs   * factor);
    f.item.fat     = round1(f.item.fat     * factor);
    f.item.cost    = round2(f.item.cost    * factor);
    total -= (f.item.grams - destino);
    f.item.grams = destino;
    pasos++;
  }

  // ── Y el gramo que sobra ──────────────────────────────────────────────
  // Los gramos se guardan por fila y REDONDEADOS a entero, así que tres
  // tomas de medio tomate (125 g) suman 376 y no 375. Ese gramo abre un
  // paquete entero, y hay un test de invariante que lo caza sin ninguna
  // tolerancia. Es exactamente el mismo gramo que `scaleIngredientAcrossMeals`
  // ya cuadra desde 2026-08-26 -- se reintrodujo aquí y volvió a salir:
  // "Tomate pide 376 g con envases de 125 g, abre un paquete para usar 1 g".
  //
  // Se quita de la fila más grande. Deja esa fila un par de gramos fuera de
  // su múltiplo exacto, y eso da igual: en pantalla se sigue leyendo "3
  // tomates", porque la cuenta redondea.
  if (total > targetG) {
    filas.sort(function (a, b) { return b.item.grams - a.item.grams; });
    var mayor = filas[0].item;
    var sobra = total - targetG;
    if (mayor.grams - sobra > 0) {
      var f2 = (mayor.grams - sobra) / mayor.grams;
      mayor.grams   = Math.round(mayor.grams - sobra);
      mayor.kcal    = round1(mayor.kcal    * f2);
      mayor.protein = round1(mayor.protein * f2);
      mayor.carbs   = round1(mayor.carbs   * f2);
      mayor.fat     = round1(mayor.fat     * f2);
      mayor.cost    = round2(mayor.cost    * f2);
      pasos++;
    }
  }

  return pasos;
}

/**
 * Devuelve el plan dentro de las reglas de las que `applyPortionSanity` ya
 * lo había sacado, pero moviendo RACIONES enteras.
 *
 * ── POR QUÉ HACE FALTA ──────────────────────────────────────────────────
 * `applyPortionSanity` corre ANTES de redondear y deja dos garantías:
 * ningún ingrediente pasa de 2,5x su mayor ración curada, y ninguno abre un
 * paquete para usar menos del 20% de él. Redondear hacia arriba rompe las
 * dos -- y las dos tienen test de invariante desde 2026-08-26, así que se
 * vio enseguida. La queja original detrás de la primera fue real: el
 * usuario recibió un plan con 1.020 g de patata.
 *
 * No se puede arreglar volviendo a llamar a `applyPortionSanity`: aquella
 * reescala por un factor cualquiera y dejaría "3,4 yogures". Esta hace el
 * mismo trabajo con la única herramienta que conserva raciones servibles,
 * que es quitar pasos enteros.
 *
 * @param {object[]} meals
 * @param {string} storeId
 * @param {number} [targetKcal] - kcal del día, para el tope del 25%
 * @returns {number} pasos quitados en total
 */
function restoreServingInvariants(meals, storeId, targetKcal) {
  if (typeof resolveServingUnit !== "function") return 0;
  var pasos = 0;

  // (0) El tope del 25% por ítem.
  //
  // Se descubrió por el camino más caro: al mover el redondeo FUERA del
  // bucle de tiers, las violaciones de cap25 de recomposición pasaron de 1
  // a 27. Dentro del bucle no se veían porque el bucle hacía de red sin que
  // nadie lo hubiera decidido -- una violación nueva le impedía cortar,
  // subía de tier, y los tiers altos permiten un cap25 más flojo, así que
  // el destrozo se tapaba solo. Quitar la red dejó el fallo a la vista.
  //
  // Es el mismo caso que (a) y (b): una garantía que ya existía y que
  // redondear hacia arriba rompe. Se arregla igual, quitando raciones.
  var kcalDia = (typeof targetKcal === "number" && targetKcal > 0)
    ? targetKcal
    : sumMeals(meals).kcal;
  if (kcalDia > 0) {
    var tope = kcalDia * 0.25;
    // Dos pasadas: bajar un ítem baja también las kcal del día, así que el
    // tope se mueve. Dos bastan -- la segunda casi nunca encuentra nada.
    for (var vuelta = 0; vuelta < 2; vuelta++) {
      var tocado = false;
      meals.forEach(function (meal) {
        (meal.items || []).forEach(function (item) {
          if (!(item.kcal > tope) || !(item.grams > 0)) return;
          // Se baja ración a ración por la rejilla real (`previousServingGrams`),
          // no restando un paso fijo: en modo "cuarto" la rejilla mezcla
          // cuartos y tercios y restar a mano deja cantidades que no existen.
          var kcalPorGramo = item.kcal / item.grams;
          var destino = item.grams;
          var quitados = 0;
          while (destino * kcalPorGramo > tope && quitados < MAX_RECORTES_RACION) {
            var anterior = previousServingGrams(destino, item.name, storeId, item.papel);
            if (anterior === null) break;
            destino = anterior;
            quitados++;
          }
          if (!quitados) return;

          var gramosFinal = Math.round(destino);
          var factor = gramosFinal / item.grams;
          item.grams   = gramosFinal;
          item.kcal    = round1(item.kcal    * factor);
          item.protein = round1(item.protein * factor);
          item.carbs   = round1(item.carbs   * factor);
          item.fat     = round1(item.fat     * factor);
          item.cost    = round2(item.cost    * factor);
          pasos += quitados;
          tocado = true;
        });
      });
      if (!tocado) break;
    }
  }

  // (a) Tope de cordura por ingrediente. El 800 absoluto es el mismo que
  // vigila el test de invariantes: un tope curado puede quedar por encima
  // si la ración más grande del catálogo es generosa.
  var caps = getCuratedPortionCaps();
  var totals = sumIngredientGrams(meals);
  Object.keys(totals).forEach(function (name) {
    var tope = Math.min(caps[name] != null ? caps[name] : Infinity, 800);
    if (totals[name] > tope) pasos += trimIngredientToServings(meals, name, tope, storeId);
  });

  // (b) Borde de envase. Recalculado DESPUÉS de (a), como en
  // applyPortionSanity: los gramos han cambiado y es el número final el que
  // decide cuántos paquetes hacen falta.
  totals = sumIngredientGrams(meals);
  Object.keys(totals).forEach(function (name) {
    var pkg = (typeof resolvePackageInfo === "function") ? resolvePackageInfo(name, storeId) : null;
    if (!pkg || !pkg.packageSizeG) return;

    var size = pkg.packageSizeG;
    var need = totals[name];
    var packs = Math.ceil(need / size);
    if (packs < 2) return;
    if (need - (packs - 1) * size > size * PACKAGE_TRIM_RATIO) return;

    // Bajar hasta caber en un paquete menos. Bajar menos sería PEOR: el
    // paquete abierto se aprovecharía todavía menos.
    pasos += trimIngredientToServings(meals, name, (packs - 1) * size, storeId);
  });

  if (pasos) {
    meals.forEach(function (meal) { meal.total = getMealTotals(meal); });
  }
  return pasos;
}

/**
 * Cuántas raciones puede quitar como mucho `enforceBudgetInServings`.
 *
 * Se declara aquí, junto a su único consumidor, y no arriba con las demás
 * constantes de ajuste: ese bloque tiene HOY siete símbolos declarados dos
 * veces (`PORTION_CAP_MULTIPLIER`, `PACKAGE_TRIM_RATIO`, `MEAL_DEFS`...),
 * con los mismos valores en ambas copias, así que la segunda gana en
 * silencio. Añadir ahí una constante nueva es invitar a que alguien edite
 * la copia muerta. Cuando eso se limpie, esta se puede mudar con ellas.
 *
 * Ocho es holgado: al plan que más le costó entrar le bastaron tres pasos.
 */
var MAX_RECORTES_RACION = 8;

/**
 * Devuelve el plan bajo su techo de compra quitando RACIONES enteras.
 *
 * Es el hermano de `enforcePurchaseBudgetCap` para el mundo de las
 * raciones. Aquel recorta con un factor cualquiera, que es justo lo que
 * aquí no se puede hacer: dejaría "3,4 yogures". Este solo sabe quitar un
 * paso de ración (un yogur, medio plátano, un cuarto de bote), que es la
 * única unidad en la que se puede deshacer lo que hizo el redondeo.
 *
 * ── POR QUÉ HACE FALTA ──────────────────────────────────────────────────
 * El tope de compra se hace cumplir ANTES de redondear, y redondear hacia
 * arriba puede abrir un paquete entero. Medido sobre 565 planes de corte:
 * el 28% sube de precio al redondear (+0,095 EUR de media) y 26 cruzaban el
 * techo, porque `enforcePurchaseBudgetCap` deja muchos planes pegados al
 * límite -- el 17% estaba a menos de 0,30 EUR de él.
 *
 * Elige por AHORRO POR GRAMO DE PROTEÍNA sacrificado: entre dos raciones
 * que ahorran lo mismo, se quita la que menos proteína cuesta. Sin ese
 * desempate el recorte se llevaba por delante justo lo que sostiene el día.
 *
 * No es un bucle abierto: como mucho `MAX_RECORTES_RACION` pasos, y para en
 * cuanto cabe. Si no cabe, se va SIN tocar más y el informe lo dirá --
 * mentir sobre el presupuesto es peor que un plan caro (ver la cabecera).
 *
 * @param {object[]} meals
 * @param {number} budget
 * @param {string} storeId
 * @param {object} [pantryState]
 * @returns {number} raciones quitadas
 */
function enforceBudgetInServings(meals, budget, storeId, pantryState) {
  if (!(budget > 0) || typeof resolveServingUnit !== "function") return 0;
  if (typeof computeDayPurchaseCost !== "function") return 0;

  var coste = computeDayPurchaseCost(meals, storeId, pantryState).purchaseCost;
  if (coste <= budget) return 0;

  var candidatos = [];
  meals.forEach(function (meal) {
    (meal.items || []).forEach(function (item) {
      var unit = resolveServingUnit(item.name, storeId, item.papel);
      if (!unit || !(unit.g > 0) || !(item.grams > 0)) return;
      // Bajar no puede dejar la fila por debajo de UNA ración: un
      // ingrediente de la receta que desaparece no es un plan más barato,
      // es otro plato. `previousServingGrams` devuelve null justo ahí.
      if (previousServingGrams(item.grams, item.name, storeId, item.papel) === null) return;
      candidatos.push({ item: item });
    });
  });

  var quitadas = 0;
  while (quitadas < MAX_RECORTES_RACION && coste > budget) {
    var mejor = null;

    candidatos.forEach(function (c) {
      var anterior = previousServingGrams(c.item.grams, c.item.name, storeId, c.item.papel);
      if (anterior === null) return;
      var destino = Math.round(anterior);
      var gramosOriginales = c.item.grams;
      c.item.grams = destino;
      var nuevo = computeDayPurchaseCost(meals, storeId, pantryState).purchaseCost;
      c.item.grams = gramosOriginales;

      var ahorro = coste - nuevo;
      if (ahorro <= 0.001) return;
      var proteinaPerdida = c.item.protein * (1 - destino / gramosOriginales);
      var ratio = ahorro / Math.max(0.1, proteinaPerdida);
      if (!mejor || ratio > mejor.ratio) mejor = { c: c, ratio: ratio, nuevo: nuevo, destino: destino };
    });

    if (!mejor) break;

    var it = mejor.c.item;
    var factor = mejor.destino / it.grams;
    it.grams   = mejor.destino;
    it.kcal    = round1(it.kcal    * factor);
    it.protein = round1(it.protein * factor);
    it.carbs   = round1(it.carbs   * factor);
    it.fat     = round1(it.fat     * factor);
    it.cost    = round2(it.cost    * factor);
    coste = mejor.nuevo;
    quitadas++;
  }

  if (quitadas) {
    meals.forEach(function (meal) { meal.total = getMealTotals(meal); });
  }
  return quitadas;
}

/** Gramos totales por ingrediente en todo el día. */
function sumIngredientGrams(meals) {
  var totals = {};
  meals.forEach(function (meal) {
    (meal.items || []).forEach(function (item) {
      totals[item.name] = (totals[item.name] || 0) + (item.grams || 0);
    });
  });
  return totals;
}

/**
 * Escala un ingrediente por igual en todas las comidas donde aparece.
 * Macros y coste se escalan CON los gramos: mover `grams` a solas dejaría
 * las kcal del ítem describiendo una cantidad que ya no existe.
 */
function scaleIngredientAcrossMeals(meals, name, factor, targetGrams) {
  var touched = [];

  meals.forEach(function (meal) {
    (meal.items || []).forEach(function (item) {
      if (item.name !== name) return;
      item.grams   = Math.round(item.grams * factor);
      item.kcal    = round1(item.kcal    * factor);
      item.protein = round1(item.protein * factor);
      item.carbs   = round1(item.carbs   * factor);
      item.fat     = round1(item.fat     * factor);
      item.cost    = round2(item.cost    * factor);
      touched.push(item);
    });
  });

  // Cuadrar el redondeo cuando el destino es EXACTO (borde de envase).
  //
  // Sin esto, un ingrediente repartido en 3 tomas puede redondear a 401 g
  // con destino 400 g -- y 1 g de más abre una bolsa entera. Sería
  // reintroducir el bug que este código existe para arreglar, en su
  // versión más absurda. Medido: pasaba en 2 de 60 planes.
  if (typeof targetGrams !== "number" || !touched.length) return;

  var sum = touched.reduce(function (a, i) { return a + i.grams; }, 0);
  var excess = sum - targetGrams;
  if (excess === 0) return;

  var biggest = touched.reduce(function (a, b) { return b.grams > a.grams ? b : a; });
  if (biggest.grams - excess <= 0) return;

  var adjusted = (biggest.grams - excess) / biggest.grams;
  biggest.grams   -= excess;
  biggest.kcal    = round1(biggest.kcal    * adjusted);
  biggest.protein = round1(biggest.protein * adjusted);
  biggest.carbs   = round1(biggest.carbs   * adjusted);
  biggest.fat     = round1(biggest.fat     * adjusted);
  biggest.cost    = round2(biggest.cost    * adjusted);
}

/**
 * Devuelve al plan las kcal que se llevó el tope, repartidas entre los
 * ingredientes que TODAVÍA tienen holgura por debajo de su propio tope.
 *
 * Se reparte proporcionalmente a las kcal actuales de cada ingrediente
 * (el que ya aporta más, absorbe más) y NUNCA se pasa del tope de nadie:
 * por eso compensar no puede reintroducir el bug de las porciones
 * gigantes. Si no queda holgura suficiente, se devuelve lo que se pueda y
 * el déficit restante lo reporta verifyPlanFeasibility como violación
 * `calories` -- que es lo correcto: mejor un plan que admite que no llega
 * que uno que finge.
 *
 * @param {object[]} meals
 * @param {number} targetKcal
 * @param {object} caps - tope en gramos por ingrediente
 * @returns {number} kcal efectivamente recuperadas
 */
function compensateCappedCalories(meals, targetKcal, caps) {
  if (!targetKcal) return 0;

  var deficit = targetKcal - sumMeals(meals).kcal;
  if (deficit <= 0) return 0;

  var totals = sumIngredientGrams(meals);
  var recovered = 0;

  // Cuánto puede crecer cada ingrediente antes de tocar su propio tope.
  var headroom = [];
  Object.keys(totals).forEach(function (name) {
    var cap = caps[name];
    var maxG = cap ? cap : totals[name] * PORTION_CAP_MULTIPLIER;
    // Y ninguna toma por encima de su tope (2026-11-06): el ingrediente crece
    // igual en todas, así que manda la que menos sitio le deja.
    var tope = (typeof topePorToma === "function") ? topePorToma(name, factorDeTopes(targetKcal)) : null;
    if (tope) {
      meals.forEach(function (meal) {
        (meal.items || []).forEach(function (item) {
          if (item.name === name && item.grams > 0) maxG = Math.min(maxG, totals[name] * tope / item.grams);
        });
      });
    }
    if (maxG <= totals[name]) return;
    headroom.push({ name: name, grams: totals[name], maxG: maxG });
  });
  if (!headroom.length) return 0;

  var kcalPerG = {};
  var totalKcalWithRoom = 0;
  headroom.forEach(function (h) {
    var k = 0;
    meals.forEach(function (meal) {
      (meal.items || []).forEach(function (item) {
        if (item.name === h.name) k += item.kcal;
      });
    });
    kcalPerG[h.name] = h.grams > 0 ? k / h.grams : 0;
    totalKcalWithRoom += k;
    h.kcal = k;
  });
  if (totalKcalWithRoom <= 0) return 0;

  headroom.forEach(function (h) {
    if (recovered >= deficit) return;
    var share = deficit * (h.kcal / totalKcalWithRoom);
    var wantG = kcalPerG[h.name] > 0 ? share / kcalPerG[h.name] : 0;
    var canG = Math.min(wantG, h.maxG - h.grams);
    if (canG <= 0) return;

    scaleIngredientAcrossMeals(meals, h.name, (h.grams + canG) / h.grams);
    recovered += canG * kcalPerG[h.name];
  });

  return round1(recovered);
}

/**
 * Por debajo de este déficit de kcal (fracción del objetivo) un día no se
 * rellena: es ruido de redondeo, no un hueco.
 */
var RELLENO_MINIMO = 0.03;

/**
 * Un día corto de calorías se rellena con lo que YA está pagado (2026-10-27):
 * lo que queda en la despensa del día (en un plan de varios días, con lo que
 * sobra de los anteriores, despensaDelPlan) y lo que sobra de los envases
 * que este mismo día compra. Nunca compra nada: el coste de compra del día
 * no cambia.
 *
 * Solo sube ingredientes que el día YA lleva, de ración de casa en ración
 * (un yogur, medio plátano, un vaso de arroz), hasta su tope de cordura
 * (getCuratedPortionCaps). Elige como compensateCappedCalories, pero por
 * pasos: el que deja el día más cerca del objetivo sin pasarse de él más de
 * lo que le faltaba.
 *
 * @param {object[]} meals
 * @param {number} targetKcal
 * @param {string} storeId
 * @param {object|null} pantryState
 * @returns {{changed:boolean, kcal:number}}
 */
function rellenarConLoPagado(meals, targetKcal, storeId, pantryState) {
  var res = { changed: false, kcal: 0 };
  if (!(targetKcal > 0) || !meals || !meals.length) return res;
  if (typeof computeDayPurchaseCost !== "function" || typeof resolveServingUnit !== "function") return res;
  var falta = targetKcal - sumMeals(meals).kcal;
  if (falta < targetKcal * RELLENO_MINIMO) return res;

  // Gramos ya pagados que el día no usa, por ingrediente.
  var libres = {};
  computeDayPurchaseCost(meals, storeId, pantryState).lines.forEach(function (l) {
    var enCasa = (pantryState && typeof getStock === "function") ? getStock(l.name, pantryState) : 0;
    var deCasa = Math.max(0, enCasa - (l.coveredFromPantry || 0));
    var deEnvase = (l.hasFixedPackage && l.packagesToBuy > 0)
      ? Math.max(0, l.packagesToBuy * l.packageSizeG - l.stillNeeded) : 0;
    libres[l.name] = deCasa + deEnvase;
  });
  var caps = getCuratedPortionCaps();
  var totales = sumIngredientGrams(meals);
  var kcalDia = targetKcal - falta;

  for (var vuelta = 0; vuelta < 40; vuelta++) {
    var mejor = null;
    meals.forEach(function (meal) {
      (meal.items || []).forEach(function (item) {
        if (!(item.grams > 0) || !(item.kcal > 0)) return;
        var unidad = resolveServingUnit(item.name, storeId, item.papel);
        if (!unidad || !(unidad.g > 0)) return;
        // Media ración donde se sirve por mitades; si no, una entera. Así la
        // fila sigue siendo una cantidad que se puede servir.
        var cuenta = servingCountFor(item.grams, unidad) + (unidad.split === "media" ? 0.5 : 1);
        var destino = Math.round(cuenta * unidad.g);
        var paso = destino - item.grams;
        if (!(paso > 0) || (libres[item.name] || 0) < paso) return;
        var tope = caps[item.name];
        if (tope && tope < (totales[item.name] || 0) + paso) return;
        // Ni una toma por encima de lo que se come de una vez (2026-11-06).
        var topeToma = (typeof topePorToma === "function") ? topePorToma(item.name, factorDeTopes(targetKcal)) : null;
        if (topeToma && topeToma < destino && item.grams < destino) return;
        var kcalPaso = item.kcal * paso / item.grams;
        if (!(kcalPaso < 2 * falta)) return;
        // Ninguna fila por encima del 25% del día (findCapViolations): sin
        // esto el relleno engordaba el arroz hasta sacar el aviso cap25.
        if ((kcalDia + kcalPaso) * 0.25 < item.kcal + kcalPaso) return;
        var nota = -Math.abs(falta - kcalPaso);
        if (!mejor || mejor.nota < nota) mejor = { item: item, destino: destino, paso: paso, kcal: kcalPaso, nota: nota };
      });
    });
    if (!mejor) break;

    var it = mejor.item;
    var factor = mejor.destino / it.grams;
    it.grams   = mejor.destino;
    it.kcal    = round1(it.kcal    * factor);
    it.protein = round1(it.protein * factor);
    it.carbs   = round1(it.carbs   * factor);
    it.fat     = round1(it.fat     * factor);
    it.cost    = round2(it.cost    * factor);
    libres[it.name] -= mejor.paso;
    totales[it.name] = (totales[it.name] || 0) + mejor.paso;
    falta -= mejor.kcal;
    kcalDia += mejor.kcal;
    res.kcal += mejor.kcal;
    res.changed = true;
    if (falta < targetKcal * 0.005) break;
  }

  if (res.changed) {
    meals.forEach(function (m) { m.total = getMealTotals(m); m.spent = round2(spentMeal(m)); });
  }
  return res;
}

// ── Lo que se come de una vez, y lo que falte con acompañamiento (2026-11-06) ─
// Ver topePorToma en dish-selector.js. El dueño eligió «рис 300 г + хлеб +
// фрукт вместо 540 г риса»: ninguna fila pasa de su tope de la toma, y si al
// día le faltan kcal se completa con lo que acompaña de verdad una comida.

/**
 * Baja a su tope de la toma (topePorToma) cualquier fila que lo pase, en
 * raciones enteras de casa (resolveServingUnit) y nunca por debajo de una.
 * @param {object[]} meals
 * @param {string} storeId
 * @param {number} kcalDia - para el tope de quien come mucho (factorDeTopes)
 * @returns {boolean} si cambió algo
 */
function aplicarTopesPorToma(meals, storeId, kcalDia) {
  var cambio = false;
  if (typeof topePorToma !== "function") return false;
  var factorTope = factorDeTopes(kcalDia);
  (meals || []).forEach(function (meal) {
    var tocada = false;
    (meal.items || []).forEach(function (item) {
      var tope = topePorToma(item.name, factorTope);
      if (!tope || !(item.grams > tope)) return;
      var unidad = (typeof resolveServingUnit === "function") ? resolveServingUnit(item.name, storeId, item.papel) : null;
      // Una pieza entera (una manzana, un huevo, un yogur) siempre cabe.
      if (unidad && unidad.g > 0 && (unidad.split === "entera" || unidad.split === "media")) tope = Math.max(tope, unidad.g);
      if (!(item.grams > tope)) return;
      var destino = tope;
      if (unidad && unidad.g > 0) {
        var paso = unidad.split === "media" ? unidad.g / 2 : (unidad.split === "cuarto" ? unidad.g / 4 : unidad.g);
        destino = Math.max(paso, Math.floor(tope / paso + 1e-9) * paso);
      }
      if (!(destino < item.grams)) return;
      var f = destino / item.grams;
      item.grams   = Math.round(destino);
      item.kcal    = round1(item.kcal    * f);
      item.protein = round1(item.protein * f);
      item.carbs   = round1(item.carbs   * f);
      item.fat     = round1(item.fat     * f);
      item.cost    = round2(item.cost    * f);
      tocada = true;
    });
    if (tocada) {
      meal.total = getMealTotals(meal);
      meal.spent = round2(spentMeal(meal));
      cambio = true;
    }
  });
  return cambio;
}

/**
 * Lo que puede acompañar una toma, por orden de preferencia. A la comida y a
 * la cena, pan si el plato no trae ya su hidrato (arroz, pasta, patata; con un
 * guiso de legumbre, sí), y fruta o un lácteo de postre; al desayuno y a los snacks, fruta, yogur o
 * un puñado de nueces. Todos están en ingredient-nutrition.js y tienen precio.
 */
var GUARNICION_PAN = ["Pan blanco", "Pan integral"];
var GUARNICION_FRUTA = ["Manzana", "Naranja", "Plátano"];
var GUARNICION_LACTEO = ["Skyr natural", "Yogur griego ligero"];
var GUARNICION_FRUTOS_SECOS = ["Nueces", "Almendras"];
var GUARNICION_POSTRE = GUARNICION_FRUTA.concat(GUARNICION_LACTEO);

/** La clase de un acompañamiento: una de cada por toma. */
function _claseDeGuarnicion(nombre) {
  if (GUARNICION_PAN.indexOf(nombre) !== -1) return "pan";
  if (GUARNICION_FRUTA.indexOf(nombre) !== -1) return "fruta";
  if (GUARNICION_LACTEO.indexOf(nombre) !== -1) return "lacteo";
  if (GUARNICION_FRUTOS_SECOS.indexOf(nombre) !== -1) return "frutos_secos";
  return null;
}

/** Gramos de UNA ración de acompañamiento: una pieza, un yogur, un puñado, un cuarto de barra o de tarrina, dos rebanadas. */
function _racionDeGuarnicion(nombre, storeId) {
  var u = (typeof resolveServingUnit === "function") ? resolveServingUnit(nombre, storeId) : null;
  if (!u || !(u.g > 0)) return 100;
  if (u.split === "cuarto") return u.g / 4;
  if (GUARNICION_PAN.indexOf(nombre) !== -1 && u.g < 50) return u.g * 2;
  return u.g;
}

/**
 * ¿Cabe este acompañamiento en el día? Ni por encima del tope del día de ese
 * ingrediente (getCuratedPortionCaps: un plátano de postre donde el plato ya
 * lleva plátano), ni abriendo un envase para usar menos de PACKAGE_TRIM_RATIO
 * de él (lo que ya hay en la despensa no abre nada).
 */
function _guarnicionCabeEnElDia(meals, nombre, g, storeId, pantryState) {
  var totales = sumIngredientGrams(meals);
  var antes = totales[nombre] || 0;
  var despues = antes + g;
  var tope = getCuratedPortionCaps()[nombre];
  if (tope && tope < despues) return false;
  var pkg = (typeof resolvePackageInfo === "function") ? resolvePackageInfo(nombre, storeId) : null;
  if (!pkg || !(pkg.packageSizeG > 0)) return true;
  var enCasa = (pantryState && typeof getStock === "function") ? getStock(nombre, pantryState) : 0;
  var size = pkg.packageSizeG;
  var envasesAntes = Math.ceil(Math.max(0, antes - enCasa) / size - 1e-9);
  var faltaDespues = Math.max(0, despues - enCasa);
  var envasesDespues = Math.ceil(faltaDespues / size - 1e-9);
  if (envasesDespues <= envasesAntes) return true;
  return !(faltaDespues - (envasesDespues - 1) * size < size * PACKAGE_TRIM_RATIO);
}

/** La clase de acompañamiento a la que ya responde un ingrediente del plato, o null. */
function _claseDelPlato(nombre) {
  var n = String(nombre || "").toLowerCase();
  if (/^pan/.test(n)) return "pan";
  if (/manzana|naranja|pl[aá]tano|fresa|kiwi|pi[nñ]a|frutos rojos|pera\b|uva|mango|melocot/.test(n)) return "fruta";
  if (/yogur|skyr|queso fresco batido|reques[oó]n|kefir|leche/.test(n)) return "lacteo";
  if (/nuez|nueces|almendra|cacahuete|anacardo/.test(n)) return "frutos_secos";
  return null;
}

/** ¿Lleva ya pan la toma? */
function _llevaPan(meal) {
  return (meal.items || []).some(function (it) { return /^pan/i.test(String(it.name || "")); });
}

/** ¿Lleva ya la toma su hidrato (pan, arroz, pasta, patata…)? */
function _llevaHidrato(meal) {
  return (meal.items || []).some(function (it) {
    var n = String(it.name || "").toLowerCase();
    // La legumbre no cuenta: un guiso de lentejas o de garbanzos se come con pan.
    return /^pan\b|arroz|pasta|patata|batata|quinoa|cusc|tortillas de trigo|tortitas de arroz|copos de ma|avena|granola/.test(n);
  });
}

/**
 * Completa con acompañamientos un día que se queda corto de kcal después de
 * los topes: de una en una, a la toma más corta respecto a su parte del día,
 * una ración de casa de lo que le pega, sin pasar del presupuesto de compra
 * del día ni poner algo que no le gusta. Cada fila nueva lleva `guarnicion`
 * («acompanamiento» o «postre»), que es lo que la pantalla dice al lado.
 *
 * @param {object[]} meals
 * @param {number} targetKcal
 * @param {string} storeId
 * @param {object|null} pantryState
 * @param {number} [budget] - compra del día; sin él, sin tope
 * @param {number} [proteinaObjetivo] - si el día va corto, primero el lácteo
 * @param {number} [hidratosObjetivo] - con él, el lácteo va primero solo si
 *   la proteína va más corta que los hidratos, y el pan sale de la lista si
 *   los hidratos ya pasan del objetivo (2026-12-16)
 * @returns {{changed:boolean, anadidos:string[]}}
 */
function anadirGuarniciones(meals, targetKcal, storeId, pantryState, budget, proteinaObjetivo, hidratosObjetivo) {
  var res = { changed: false, anadidos: [] };
  if (!(targetKcal > 0) || !meals || !meals.length) return res;
  if (typeof resolveIngredientNutrition !== "function" || typeof resolveIngredientPrice !== "function") return res;
  var dislikes = (typeof getDislikes === "function") ? (getDislikes() || []) : [];
  function noGusta(nombre) {
    return dislikes.length && typeof matchesDislike === "function" && matchesDislike(nombre, dislikes);
  }
  var ratioDe = {};
  MEAL_DEFS.forEach(function (d) { ratioDe[d.key] = d.ratio; });
  var ratioSuma = meals.reduce(function (a, m) { return a + (ratioDe[m.key] || 0); }, 0) || 1;
  function cabeEnElPresupuesto() {
    if (!(budget > 0) || !isFinite(budget) || typeof computeDayPurchaseCost !== "function") return true;
    return !(budget + 0.005 < computeDayPurchaseCost(meals, storeId, pantryState).purchaseCost);
  }
  var sinSitio = [];

  for (var vuelta = 0; vuelta < 14; vuelta++) {
    var falta = targetKcal - sumMeals(meals).kcal;
    if (falta < targetKcal * 0.04) break;
    var peor = null;
    var peorRatio = Infinity;
    meals.forEach(function (m) {
      if (sinSitio.indexOf(m) !== -1) return;
      var objetivo = targetKcal * (ratioDe[m.key] || 0) / ratioSuma;
      if (!(objetivo > 0)) return;
      var r = getMealTotals(m).kcal / objetivo;
      if (r < peorRatio) { peorRatio = r; peor = m; }
    });
    if (!peor || 0.97 < peorRatio) break;

    var principal = peor.key === "lunch" || peor.key === "dinner";
    var hoy = sumMeals(meals);
    var rProt = proteinaObjetivo > 0 ? hoy.protein / proteinaObjetivo : Infinity;
    var rHid = hidratosObjetivo > 0 ? hoy.carbs / hidratosObjetivo : Infinity;
    // Lo que más falta, primero: con hidratos más cortos que la proteína, la
    // fruta va antes que el lácteo aunque a la proteína le falte un poco.
    var faltaProteina = rProt < 0.95 && rProt <= rHid;
    var postres = faltaProteina ? GUARNICION_LACTEO.concat(GUARNICION_FRUTA) : GUARNICION_FRUTA.concat(GUARNICION_LACTEO);
    // En la mesa española el pan va con casi todo: primero si el plato no trae
    // su hidrato, y si ya lo trae (arroz, pasta), después del postre. Con los
    // hidratos del día ya pasados, sin pan.
    var sinPan = rHid > 1.1;
    var lista = (!principal || sinPan) ? postres.slice()
      : (_llevaHidrato(peor) ? postres.concat(GUARNICION_PAN) : GUARNICION_PAN.concat(postres));
    if (peor.key === "snack" || peor.key === "snack2") lista = lista.concat(GUARNICION_FRUTOS_SECOS);
    // Variedad: dentro de cada clase, primero lo que hoy sale menos (el mismo
    // yogur en las cinco tomas no es un menú), y nada más de dos veces al día.
    var usos = {};
    meals.forEach(function (m) {
      (m.items || []).forEach(function (it) { if (it.guarnicion) usos[it.name] = (usos[it.name] || 0) + 1; });
    });
    lista = lista.filter(function (n) { return (usos[n] || 0) < 2; });
    var primeroDeClase = {};
    lista.forEach(function (n, i) {
      var c = _claseDeGuarnicion(n);
      if (!(c in primeroDeClase)) primeroDeClase[c] = i;
    });
    lista = lista.map(function (n, i) { return { n: n, i: i, c: primeroDeClase[_claseDeGuarnicion(n)], u: usos[n] || 0 }; })
      .sort(function (a, b) { return (a.c - b.c) || (a.u - b.u) || (a.i - b.i); })
      .map(function (x) { return x.n; });
    // Ni lo que el plato ya trae: con un batido de plátano, otra fruta no; con
    // un yogur, otro lácteo no.
    var clasesPuestas = {};
    (peor.items || []).forEach(function (it) {
      var c = it.guarnicion ? _claseDeGuarnicion(it.name) : _claseDelPlato(it.name);
      if (c) clasesPuestas[c] = true;
    });
    var puesto = false;
    for (var i = 0; i < lista.length && !puesto; i++) {
      var nombre = lista[i];
      if (noGusta(nombre)) continue;
      if ((peor.items || []).some(function (it) { return it.name === nombre; })) continue;
      // Uno de cada clase por toma: un pan, una fruta, un lácteo.
      if (clasesPuestas[_claseDeGuarnicion(nombre)]) continue;
      if (GUARNICION_PAN.indexOf(nombre) !== -1 && _llevaPan(peor)) continue;
      var nut = resolveIngredientNutrition(nombre);
      if (!nut || !nut.resolved) continue;
      var g = _racionDeGuarnicion(nombre, storeId);
      // Con la toma muy corta, el doble de pan (medio cuarto más de barra).
      if (GUARNICION_PAN.indexOf(nombre) !== -1 && peorRatio < 0.8) g = g * 2;
      var kcal = nut.kcal * g / 100;
      if (falta * 1.5 < kcal) continue;   // no se pasa del día por un acompañamiento
      if (!_guarnicionCabeEnElDia(meals, nombre, g, storeId, pantryState)) continue;
      var precio = resolveIngredientPrice(nombre, storeId);
      var item = {
        name: nombre, grams: Math.round(g),
        kcal: round1(kcal), protein: round1(nut.protein * g / 100), carbs: round1(nut.carbs * g / 100), fat: round1(nut.fat * g / 100),
        cost: round2((precio && precio.pricePer100g ? precio.pricePer100g : 0) * g / 100),
        prep: 0, ready: false, taste: peor.taste,
        priceSource: precio ? precio.source : "default", nutritionSource: "real",
        guarnicion: (principal && GUARNICION_POSTRE.indexOf(nombre) !== -1) ? "postre" : "acompanamiento"
      };
      peor.items.push(item);
      if (!cabeEnElPresupuesto()) { peor.items.pop(); continue; }
      peor.total = getMealTotals(peor);
      peor.spent = round2(spentMeal(peor));
      res.changed = true;
      res.anadidos.push(peor.key + ":" + nombre);
      puesto = true;
    }
    // Sin sitio para otro acompañamiento: una ración más de uno que ya lleva
    // (2026-12-16). Quien come 3.600 kcal llenaba sus tres clases (pan, fruta,
    // lácteo) y se quedaba un 10% corto; dos rebanadas más de pan o un segundo
    // yogur es lo que haría en casa. Nunca más de GUARNICION_RACIONES_MAX.
    if (!puesto) puesto = _otraRacionDeGuarnicion(peor, meals, falta, storeId, pantryState, sinPan, faltaProteina, cabeEnElPresupuesto);
    if (puesto) { res.changed = true; continue; }
    sinSitio.push(peor);
  }
  return res;
}

/** Raciones de un mismo acompañamiento en una toma, como mucho. */
var GUARNICION_RACIONES_MAX = 2;

/**
 * Sube una ración un acompañamiento que la toma ya lleva (ver
 * anadirGuarniciones). Primero la clase que más le falta al día.
 * @returns {boolean} si subió alguno
 */
function _otraRacionDeGuarnicion(meal, meals, falta, storeId, pantryState, sinPan, faltaProteina, cabeEnElPresupuesto) {
  var orden = faltaProteina ? ["lacteo", "fruta", "pan"] : ["pan", "fruta", "lacteo"];
  var candidatos = (meal.items || []).filter(function (it) {
    var c = it.guarnicion ? _claseDeGuarnicion(it.name) : null;
    if (!c || orden.indexOf(c) === -1) return false;
    if (c === "pan" && sinPan) return false;
    // Por gramos, no por veces: el pan de una toma muy corta ya sale doble.
    return it.grams + _racionDeGuarnicion(it.name, storeId) <= GUARNICION_RACIONES_MAX * _racionDeGuarnicion(it.name, storeId) + 1;
  }).sort(function (a, b) {
    return orden.indexOf(_claseDeGuarnicion(a.name)) - orden.indexOf(_claseDeGuarnicion(b.name));
  });
  for (var i = 0; i < candidatos.length; i++) {
    var it = candidatos[i];
    var racion = _racionDeGuarnicion(it.name, storeId);
    if (!(racion > 0) || !(it.grams > 0)) continue;
    var kcalRacion = it.kcal * racion / it.grams;
    if (falta * 1.5 < kcalRacion) continue;
    if (!_guarnicionCabeEnElDia(meals, it.name, racion, storeId, pantryState)) continue;
    var antes = { grams: it.grams, kcal: it.kcal, protein: it.protein, carbs: it.carbs, fat: it.fat, cost: it.cost };
    var f = (it.grams + racion) / it.grams;
    it.grams = Math.round(it.grams + racion);
    it.kcal = round1(it.kcal * f);
    it.protein = round1(it.protein * f);
    it.carbs = round1(it.carbs * f);
    it.fat = round1(it.fat * f);
    it.cost = round2(it.cost * f);
    if (!cabeEnElPresupuesto()) {
      Object.keys(antes).forEach(function (k) { it[k] = antes[k]; });
      continue;
    }
    meal.total = getMealTotals(meal);
    meal.spent = round2(spentMeal(meal));
    return true;
  }
  return false;
}

/**
 * Hidratos de más y proteína de menos: se cambia una cosa por la otra
 * (2026-12-16). Los platos de definición con legumbre, pan o pasta dejaban
 * a una mujer de 62 kg con el 150% de sus hidratos y el 65% de su proteína,
 * con las kcal en su sitio, así que ningún paso anterior lo tocaba: todos
 * miran kcal y proteína por separado.
 *
 * Baja de ración en ración (o un 15% si no hay ración de casa) el
 * ingrediente con más hidratos de los que son sobre todo hidrato, y deja
 * que anadirGuarniciones devuelva las kcal con un lácteo. Nunca baja una
 * fila por debajo de una ración ni de la mitad de lo que tenía al empezar;
 * un acompañamiento sí puede salir entero. Bajar nunca encarece la compra.
 *
 * @param {object[]} meals
 * @param {object} profile - calories, protein, carbs
 * @param {string} storeId
 * @param {object|null} pantryState
 * @param {number} budget
 * @returns {boolean} si cambió algo
 */
function cambiarHidratosPorProteina(meals, profile, storeId, pantryState, budget) {
  if (!meals || !meals.length || !(profile && profile.carbs > 0 && profile.protein > 0 && profile.calories > 0)) return false;
  var cambio = false;
  // Gramos de cada fila al empezar (filas y gramos en paralelo: ES5, sin Map).
  var filas = [], gramosIniciales = [];
  meals.forEach(function (m) { (m.items || []).forEach(function (it) { filas.push(it); gramosIniciales.push(it.grams); }); });
  function inicialDe(it) { var i = filas.indexOf(it); return i === -1 ? it.grams : gramosIniciales[i]; }

  for (var vuelta = 0; vuelta < HIDRATOS_POR_PROTEINA_VUELTAS; vuelta++) {
    var t = sumMeals(meals);
    var rHid = t.carbs / profile.carbs;
    var rProt = t.protein / profile.protein;
    if (!(rHid > HIDRATOS_DE_MAS) || !(rProt < 1)) break;
    // Si lo quitado no ha vuelto (sin sitio ni dinero para el lácteo), parar
    // antes de dejar el día corto de kcal.
    if (t.kcal < profile.calories * KCAL_MINIMAS_AL_CAMBIAR) break;

    var mejor = null, mejorMeal = null, mejorPaso = 0;
    meals.forEach(function (m) {
      (m.items || []).forEach(function (it) {
        if (!(it.grams > 0) || !(it.kcal > 0)) return;
        // Ni la verdura (esHidratoDelPlato): quitar zanahoria no arregla nada.
        if (!esHidratoDelPlato(it, HIDRATO_DOMINANTE)) return;
        // La legumbre no: es hidrato, pero también la proteína de un plan
        // barato, y bajarla quita justo lo que falta.
        if (it.protein * 4 >= PROTEINA_EN_UN_HIDRATO * it.kcal) return;
        var unidad = (typeof resolveServingUnit === "function") ? resolveServingUnit(it.name, storeId, it.papel) : null;
        var paso;
        if (it.guarnicion) {
          paso = Math.min(it.grams, _racionDeGuarnicion(it.name, storeId));
        } else if (unidad && unidad.g > 0) {
          paso = unidad.split === "media" ? unidad.g / 2 : (unidad.split === "cuarto" ? unidad.g / 4 : unidad.g);
        } else {
          paso = Math.max(20, Math.round(it.grams * 0.15 / 10) * 10);
        }
        var queda = it.grams - paso;
        if (!it.guarnicion) {
          var suelo = Math.max(paso, inicialDe(it) * 0.5);
          if (queda + 1e-9 < suelo) return;
        } else if (queda < -1e-9) {
          return;
        }
        if (!mejor || it.carbs > mejor.carbs) { mejor = it; mejorMeal = m; mejorPaso = paso; }
      });
    });
    if (!mejor) break;

    if (mejor.guarnicion && mejor.grams - mejorPaso < 1) {
      mejorMeal.items.splice(mejorMeal.items.indexOf(mejor), 1);
    } else {
      var f = (mejor.grams - mejorPaso) / mejor.grams;
      mejor.grams = Math.round(mejor.grams - mejorPaso);
      mejor.kcal = round1(mejor.kcal * f);
      mejor.protein = round1(mejor.protein * f);
      mejor.carbs = round1(mejor.carbs * f);
      mejor.fat = round1(mejor.fat * f);
      mejor.cost = round2(mejor.cost * f);
    }
    mejorMeal.total = getMealTotals(mejorMeal);
    mejorMeal.spent = round2(spentMeal(mejorMeal));
    cambio = true;
    // Las kcal que se van vuelven en proteína: primero subiendo lo proteico
    // que ya lleva el día, y si no cabe, con un lácteo de acompañamiento.
    var quitadas = t.kcal - sumMeals(meals).kcal;
    if (!_subirProteina(meals, mejorMeal, quitadas, profile.calories, storeId, pantryState, budget)) {
      anadirGuarniciones(meals, profile.calories, storeId, pantryState, budget, profile.protein, profile.carbs);
    }
  }
  return cambio;
}

/**
 * Sube lo proteico del día (sobre todo proteína, por debajo de su tope de la
 * toma) unas `kcal`, primero en la toma `preferida`. Una fila cada vez, y se
 * deshace si la compra pasa del presupuesto.
 * @returns {boolean} si subió algo
 */
function _subirProteina(meals, preferida, kcal, kcalDia, storeId, pantryState, budget) {
  if (!(kcal > 0)) return false;
  var factorTope = (typeof factorDeTopes === "function") ? factorDeTopes(kcalDia) : 1;
  var opciones = [];
  // Tampoco por encima del tope del DÍA (getCuratedPortionCaps): las claras
  // de dos tomas sumaban 627 g con un tope de 550.
  var delDia = sumIngredientGrams(meals);
  var topesDia = getCuratedPortionCaps();
  meals.forEach(function (m) {
    (m.items || []).forEach(function (it) {
      if (!(it.grams > 0) || !(it.kcal > 0) || it.guarnicion) return;
      if (!(it.protein * 4 >= PROTEINA_DOMINANTE * it.kcal)) return;
      var tope = (typeof topePorToma === "function") ? topePorToma(it.name, factorTope) : null;
      var hueco = tope ? tope - it.grams : it.grams;
      var topeDia = topesDia[it.name];
      if (topeDia) hueco = Math.min(hueco, topeDia - (delDia[it.name] || 0));
      if (!(hueco >= 10)) return;
      opciones.push({ it: it, m: m, hueco: hueco, densidad: it.protein / it.kcal });
    });
  });
  opciones.sort(function (a, b) {
    return ((b.m === preferida) - (a.m === preferida)) || (b.densidad - a.densidad);
  });
  for (var i = 0; i < opciones.length; i++) {
    var o = opciones[i], it = o.it;
    var kcalPorG = it.kcal / it.grams;
    // En raciones de casa si las tiene (un huevo, un yogur), si no de 5 en 5 g.
    var unidad = (typeof resolveServingUnit === "function") ? resolveServingUnit(it.name, storeId, it.papel) : null;
    var paso = (unidad && unidad.g > 0)
      ? (unidad.split === "media" ? unidad.g / 2 : (unidad.split === "cuarto" ? unidad.g / 4 : unidad.g))
      : 5;
    var mas = Math.min(Math.floor(o.hueco / paso + 1e-9), Math.round(kcal / kcalPorG / paso)) * paso;
    if (!(mas >= Math.max(10, paso - 1e-9))) continue;
    var antes = { grams: it.grams, kcal: it.kcal, protein: it.protein, carbs: it.carbs, fat: it.fat, cost: it.cost };
    var f = (it.grams + mas) / it.grams;
    it.grams = Math.round(it.grams + mas);
    it.kcal = round1(it.kcal * f);
    it.protein = round1(it.protein * f);
    it.carbs = round1(it.carbs * f);
    it.fat = round1(it.fat * f);
    it.cost = round2(it.cost * f);
    var compra = (budget > 0 && isFinite(budget) && typeof computeDayPurchaseCost === "function")
      ? computeDayPurchaseCost(meals, storeId, pantryState).purchaseCost : 0;
    if (budget + 0.005 < compra) {
      Object.keys(antes).forEach(function (k) { it[k] = antes[k]; });
      continue;
    }
    o.m.total = getMealTotals(o.m);
    o.m.spent = round2(spentMeal(o.m));
    return true;
  }
  return false;
}

/** Una fila es "sobre todo proteína" si de ahí sale esta parte de sus kcal. */
var PROTEINA_DOMINANTE = 0.5;

/** Vueltas como mucho de cambiarHidratosPorProteina. */
var HIDRATOS_POR_PROTEINA_VUELTAS = 8;
/** Por encima de esta fracción de su objetivo, los hidratos del día sobran. */
var HIDRATOS_DE_MAS = 1.1;
/** Una fila es "sobre todo hidrato" si de ahí sale esta parte de sus kcal. */
var HIDRATO_DOMINANTE = 0.6;
/** Un hidrato con esta parte de sus kcal en proteína (lentejas, garbanzos) no se baja. */
var PROTEINA_EN_UN_HIDRATO = 0.2;
/** Por debajo de esta fracción de las kcal del día, no se quita más hidrato. */
var KCAL_MINIMAS_AL_CAMBIAR = 0.94;

/**
 * Mayor ración CURADA de cada ingrediente x PORTION_CAP_MULTIPLIER.
 * Se calcula una vez y se memoiza: dishes.js no cambia en runtime.
 */
var _curatedPortionCaps = null;

function getCuratedPortionCaps() {
  if (_curatedPortionCaps) return _curatedPortionCaps;

  var maxByName = {};
  if (typeof DISH_DB !== "undefined") {
    DISH_DB.forEach(function (dish) {
      (dish.items || []).forEach(function (item) {
        maxByName[item.name] = Math.max(maxByName[item.name] || 0, item.g || 0);
      });
    });
  }

  _curatedPortionCaps = {};
  Object.keys(maxByName).forEach(function (name) {
    _curatedPortionCaps[name] = maxByName[name] * PORTION_CAP_MULTIPLIER;
  });

  return _curatedPortionCaps;
}

/**
 * Recorta el plan hasta que el coste de COMPRA agregado del día (paquetes
 * reales necesarios, descontando despensa) quepa en el presupuesto —
 * nunca el coste de uso (ver cabecera del archivo, "Presupuesto: coste de
 * compra, no de uso"). Reemplaza al antiguo enforceBudgetCap() (que
 * recortaba mirando solo item.cost, el coste de USO de cada ítem por
 * separado — eso podía "arreglar" el número mostrado sin comprar ni un
 * paquete menos de verdad, exactamente el bug que motivó este rediseño).
 *
 * Cada recorte se evalúa recalculando el purchaseCost REAL agregado de
 * TODO el día (computeDayPurchaseCost) desde cero — nunca se asume ni se
 * estima cuánto "debería" bajar. Esto es deliberado: reducir 10 g de un
 * ingrediente cuyo envase sigue haciendo falta comprar entero no ahorra
 * nada de verdad, y este bucle nunca lo contaría como progreso porque
 * vuelve a medir el número real después de cada cambio, no antes.
 *
 * Selección del ítem a recortar: la PEOR relación proteína / coste-de-
 * COMPRA de su ingrediente (agregado del día) — mismo criterio de
 * "ineficiencia" que el recorte antiguo, pero medido con el número que de
 * verdad se está intentando bajar. Un ingrediente ya cubierto del todo
 * por la despensa (purchaseCost=0 para ese ingrediente) nunca se recorta
 * por presupuesto: quitarlo no ahorraría nada.
 *
 * ── NUNCA borra un ingrediente de la receta (2026-09-02) ────────────────
 * Antes, cuando un ítem bajaba de 25 g se ELIMINABA del plato. Combinado
 * con el criterio de arriba eso tenía una consecuencia sistemática que
 * nadie había medido: una verdura no aporta proteína y sí tiene coste de
 * compra (por 28 g de zanahoria hay que abrir una bolsa de 1 kg), así que
 * su ratio es ~0 y era SIEMPRE la peor -- la recortaban una y otra vez
 * hasta borrarla, mientras el arroz, con algo de proteína y casi gratis,
 * no se tocaba jamás.
 *
 * Medido sobre 1.000 tomas: al 5,7% le faltaba un ingrediente de su propia
 * receta, y en 52 casos el plato se servía sin lo que lleva EN EL NOMBRE
 * ("Huevo duro con zanahoria" sin zanahoria, "Jamón serrano con manzana"
 * sin manzana). Las víctimas eran justo las esperables: zanahoria,
 * aguacate, tomate, frutos rojos, espinacas, pepino, brócoli, pimiento.
 * Y no hacía falta: solo 1 de 200 planes tenía violación de presupuesto,
 * o sea que el recorte iba mucho más lejos de lo necesario.
 *
 * Ahora hay un suelo (MIN_TRIMMED_GRAMS): un ítem que ya está en el suelo
 * no se recorta más, se pasa al siguiente peor. Si NINGUNO se puede
 * recortar, el bucle para y el exceso se reporta como violación `budget`
 * -- misma filosofía que compensateCappedCalories: mejor un plan que
 * admite que no cabe que uno que finge cabiendo porque le ha quitado la
 * verdura al plato.
 *
 * @param {object[]} meals
 * @param {number}   budget
 * @param {string}   storeId
 * @param {object|null} pantryState
 * @returns {{ total: object, purchase: object, trims: number }}
 */

/**
 * Por debajo de esto un ingrediente deja de ser una ración y pasa a ser
 * una guarnición simbólica, así que no se recorta más. El código anterior
 * ya trataba 25 g como "demasiado poco para molestarse" (era su umbral
 * para borrar); 15 g es deliberadamente más conservador, para no dejar
 * fuera cosas que en la receta ya son pequeñas de por sí (miel, aceite).
 */
var MIN_TRIMMED_GRAMS = 15;

function enforcePurchaseBudgetCap(meals, budget, storeId, pantryState) {
  var purchase = computeDayPurchaseCost(meals, storeId, pantryState);
  var trims = 0;
  var TRIM_FACTOR = 0.75;
  // Ítems que ya se ha comprobado que recortar NO abarata la compra: se
  // dejan en paz en las vueltas siguientes en vez de volver a probarlos.
  var useless = [];

  while (purchase.purchaseCost > budget + 0.01 && trims < 40) {
    var costByIngredient = {};
    purchase.lines.forEach(function (line) {
      costByIngredient[normalizeIngredientKey(line.name)] = line.purchaseCost;
    });

    var worstItem = null, worstMeal = null, worstRatio = Infinity;
    meals.forEach(function (meal) {
      meal.items.forEach(function (item) {
        if (item.grams <= 0) return;
        // Recortar esto lo dejaría en nada: ya ha dado lo que podía dar.
        if (item.grams * TRIM_FACTOR < MIN_TRIMMED_GRAMS) return;
        if (useless.indexOf(item) !== -1) return;
        var ingredientPurchaseCost = costByIngredient[normalizeIngredientKey(item.name)] || 0;
        if (ingredientPurchaseCost <= 0) return; // ya cubierto por despensa (o sin coste) -- recortarlo no ahorra nada
        var ratio = item.protein / ingredientPurchaseCost;
        if (ratio < worstRatio) { worstRatio = ratio; worstItem = item; worstMeal = meal; }
      });
    });

    // Nada recortable: ni queda holgura ni se va a inventar borrando
    // ingredientes. El exceso lo reporta verifyPlanFeasibility.
    if (!worstItem) break;

    // ── Recorta, y DESHACE si no ha servido de nada ────────────────────
    // El ratio compara la proteína de UN ítem contra el coste del
    // ingrediente en TODO EL DÍA, así que un ingrediente repartido en dos
    // tomas hace que la toma pequeña parezca siempre la peor -- y
    // recortarla no baja la compra ni un céntimo, porque la toma grande
    // sigue necesitando los mismos paquetes. Sin esta comprobación el
    // bucle destrozaba el plan sin ahorrar: medido, un desayuno de
    // "Pan con atún y tomate" quedaba en 15 g de atún y 16 g de tomate
    // mientras la cena seguía comprando las mismas latas, y el día acababa
    // 1.019 kcal por debajo del objetivo SIN salirse del presupuesto.
    var before = {
      grams: worstItem.grams, kcal: worstItem.kcal, protein: worstItem.protein,
      carbs: worstItem.carbs, fat: worstItem.fat, cost: worstItem.cost
    };
    var costBefore = purchase.purchaseCost;

    worstItem.grams   = round1(worstItem.grams   * TRIM_FACTOR);
    worstItem.kcal    = round1(worstItem.kcal    * TRIM_FACTOR);
    worstItem.protein = round1(worstItem.protein * TRIM_FACTOR);
    worstItem.carbs   = round1(worstItem.carbs   * TRIM_FACTOR);
    worstItem.fat     = round1(worstItem.fat     * TRIM_FACTOR);
    worstItem.cost    = round2(worstItem.cost    * TRIM_FACTOR);
    worstMeal.total = getMealTotals(worstMeal);
    worstMeal.spent = round2(spentMeal(worstMeal));

    var after = computeDayPurchaseCost(meals, storeId, pantryState);
    if (after.purchaseCost >= costBefore - 0.005) {
      // No ha abaratado nada: se revierte y no se vuelve a intentar.
      worstItem.grams = before.grams; worstItem.kcal = before.kcal;
      worstItem.protein = before.protein; worstItem.carbs = before.carbs;
      worstItem.fat = before.fat; worstItem.cost = before.cost;
      worstMeal.total = getMealTotals(worstMeal);
      worstMeal.spent = round2(spentMeal(worstMeal));
      useless.push(worstItem);
      continue;
    }

    purchase = after;
    trims++;
    // Un recorte que SÍ ha servido mueve los bordes de envase de todo el
    // día: lo que antes no ahorraba nada puede ahorrarlo ahora, así que la
    // lista de descartados deja de ser válida.
    useless.length = 0;
  }

  return { total: sumMeals(meals), purchase: purchase, trims: trims };
}

/**
 * Compara el plan YA CONSTRUIDO contra las cifras ORIGINALES del usuario.
 * El presupuesto ahora debería cumplirse casi siempre gracias a
 * enforcePurchaseBudgetCap; esta comprobación queda como red de
 * seguridad, no como mecanismo principal de control. El presupuesto se
 * compara contra total.purchaseCost (coste de COMPRA real, consciente de
 * despensa) — nunca total.cost (usageCost, solo informativo). Ver
 * cabecera del archivo.
 *
 * @param {object[]} meals
 * @param {object}   total
 * @param {object}   profile
 * @param {object}   data
 * @returns {object[]}
 */
function verifyPlanFeasibility(meals, total, profile, data) {
  var violations = [];

  if (total.purchaseCost > data.budget + 0.01) {
    violations.push({
      type: "budget",
      exceededBy: round2(total.purchaseCost - data.budget),
      purchaseCost: total.purchaseCost,
      usageCost: total.cost
    });
  }

  meals.forEach(function (meal) {
    var limite = tiempoDeLaToma(data, meal.key);
    if (meal.prep > limite) {
      violations.push({ type: "time", meal: meal.key, exceededBy: meal.prep - limite });
    }
  });

  findCapViolations(meals, total.kcal, 0.25).forEach(function (v) {
    violations.push({ type: "cap25", meal: v.meal, item: v.item });
  });

  var kcalDeltaPct = Math.abs(total.kcal - profile.calories) / Math.max(profile.calories, 1);
  if (kcalDeltaPct > 0.15) {
    violations.push({ type: "calories", deltaPct: round1(kcalDeltaPct * 100) });
  }

  var proteinDelta = profile.protein - total.protein;
  if (proteinDelta > 0.15 * profile.protein) {
    violations.push({ type: "protein", deltaG: round1(proteinDelta) });
  }

  return violations;
}

/**
 * Función objetivo para comparar planes candidatos entre niveles de
 * relajación. Más alto es mejor. Un hueco de presupuesto genuinamente
 * irresoluble penaliza mucho más que una simplificación de ración, que a
 * su vez penaliza más que un simple desvío de tiempo/sabor.
 *
 * @param {object} attempt
 * @param {object} profile
 * @param {object} data
 * @returns {number}
 */
function scorePlan(attempt, profile, data) {
  var total = attempt.total;

  var budgetOverrun = Math.max(0, (total.purchaseCost - data.budget) / Math.max(data.budget, 0.01));
  var timePenalty = attempt.meals.reduce(function (sum, m) {
    return sum + Math.max(0, m.prep - tiempoDeLaToma(data, m.key));
  }, 0) / 100;
  var kcalDev    = Math.abs(total.kcal    - profile.calories) / Math.max(profile.calories, 1);
  var proteinDev = Math.abs(total.protein - profile.protein)  / Math.max(profile.protein, 1);
  var capViolations = findCapViolations(attempt.meals, total.kcal, 0.25).length;
  var dataGaps = attempt.violations.filter(function (v) { return v.type === "data_unavailable"; }).length;
  var budgetInfeasible = attempt.violations.filter(function (v) { return v.type === "budget_infeasible"; }).length;
  var simplified = attempt.simplifiedCategories ? attempt.simplifiedCategories.length : 0;

  return 100
    - (budgetOverrun     * 40)
    - (timePenalty       * 20)
    - (kcalDev           * 60)
    - (proteinDev        * 40)
    - (capViolations     * 15)
    - (dataGaps          * 100)
    - (budgetInfeasible  * 80)
    - (simplified        * 10);
}

/** La clave de traducción de cada titular de HEADLINES (más arriba). */
var HEADLINE_KEYS = {
  perfect:  "ui.plan_titular_perfecto",
  adjusted: "ui.plan_titular_ajustado",
  minimal:  "ui.plan_titular_minimo"
};

/**
 * Construye el informe transparente que consumirá la UI.
 *
 * @param {object} attempt
 * @param {object} profile
 * @param {object} data
 * @returns {object}
 */
function buildCompromiseReport(attempt, profile, data) {
  var tierDef = RELAXATION_TIERS[attempt.tier];
  var relaxations = [];

  // Cada nota lleva DOS cosas: `note`, el texto en español de siempre, y
  // `noteKey` + `noteParams`, con lo que la interfaz la dice en el idioma de la
  // pantalla (describePlanReport). El informe guarda la clave y los números, no
  // el texto traducido: así sigue valiendo si se cambia de idioma, y el motor
  // no depende de que haya tablas cargadas. Que `note` y la clave digan lo
  // mismo en español lo vigila tests/plan-report.test.js.
  if (!tierDef.respectTaste) {
    relaxations.push({
      constraint: "taste",
      note: "Se incluyeron platos fuera de tu preferencia de sabor.",
      noteKey: "ui.plan_ajuste_sabor", noteParams: {}
    });
  }
  if (tierDef.prepAdd > 0) {
    relaxations.push(isFinite(tierDef.prepAdd)
      ? {
          constraint: "time",
          note: "Se permitió hasta " + tierDef.prepAdd + " min más de preparación de lo solicitado.",
          noteKey: "ui.plan_ajuste_tiempo", noteParams: { min: tierDef.prepAdd }
        }
      : {
          constraint: "time",
          note: "Se ignoró el límite de tiempo de preparación.",
          noteKey: "ui.plan_ajuste_sin_tiempo", noteParams: {}
        });
  }
  // Solo si de verdad algún ingrediente pasa del 25%: el nivel lo PERMITE,
  // pero si nadie lo usó, decirlo contradecía la nota «Ningún alimento supera
  // el 25%» del mismo plan (2026-11-11, visto en el Chrome del dueño).
  if (tierDef.cap25 > 0.25 && attempt.meals && attempt.total &&
      findCapViolations(attempt.meals, attempt.total.kcal, 0.25).length) {
    relaxations.push({
      constraint: "cap25",
      note: "Se permitió que un ítem supere el 25% de las kcal diarias (hasta " + Math.round(tierDef.cap25 * 100) + "%).",
      noteKey: "ui.plan_ajuste_tope25", noteParams: { pct: Math.round(tierDef.cap25 * 100) }
    });
  }
  // El presupuesto NUNCA aparece aquí como "relajación permitida": no se
  // relaja jamás. Lo que sí puede aparecer es la simplificación de ración
  // (menu_simplified) y la inviabilidad real (budget_infeasible / budget),
  // ambas ya presentes en attempt.violations.

  var storeName = PRICE_CATALOGS[data.store] ? PRICE_CATALOGS[data.store].storeName : data.store;

  var status;
  // "budget" (coste de COMPRA real por encima del presupuesto incluso
  // después de recortar al máximo, enforcePurchaseBudgetCap) es, a
  // efectos de gravedad del status, tan serio como "budget_infeasible"
  // (la cascada de selección no encontró nada que cupiera ni reduciendo
  // ración): en ambos casos el usuario pagaría más de lo que pidió si se
  // aceptara el plan tal cual, así que ninguno de los dos puede quedar
  // como "adjusted" (que implica "sí respeta tu presupuesto, solo se
  // ajustó otra cosa").
  var hasBudgetIssue = attempt.violations.some(function (v) {
    return v.type === "budget_infeasible" || v.type === "budget";
  });
  // Lo mismo con las kcal o la proteína fuera de tolerancia (más de un 15%,
  // verifyPlanFeasibility): un día de 3.871 kcal con 8 € que sale a 2.149
  // no está "ajustado", es lo mínimo que da el dinero (2026-12-16). Antes
  // solo lo decía si además se pasaba del presupuesto.
  var hasMacroIssue = attempt.violations.some(function (v) {
    return v.type === "calories" || v.type === "protein";
  });
  if (attempt.tier === 0 && attempt.violations.length === 0) {
    status = "perfect";
  } else if (attempt.tier >= MAX_RELAXATION_TIER || hasBudgetIssue || hasMacroIssue) {
    status = "minimal";
  } else {
    status = "adjusted";
  }

  var headline = HEADLINES[status];
  var headlineKey = HEADLINE_KEYS[status];
  var headlineParams = {};
  if (hasBudgetIssue) {
    var achieved = round2(attempt.total.purchaseCost);
    var shortfall = round2(Math.max(0, achieved - data.budget));
    // En un plan de varios dias el techo de ESTE dia es mas alto que lo que
    // el usuario eligio (ver PLAN_DAYS_BUDGET_3 / _7). Decirle "no cabe en
    // 13,80 €" cuando el eligio 12 seria mentirle con una cifra que no ha
    // visto nunca, asi que se nombran las dos y se explica de donde sale.
    var variosDias = data.planDays > 1;
    var elMargen = variosDias
      ? data.budgetPorDia + " € al día (en un plan de " + data.planDays + " días este día " +
        "puede llegar a " + data.budget + " €, porque los paquetes se reparten entre todos)"
      : data.budget + " € de presupuesto de compra";
    // El margen es una frase suelta que se mete DENTRO del titular: va como
    // un mensaje anidado, {key, params}, que tFormat traduce antes de meterlo.
    var margen = variosDias
      ? { key: "ui.plan_margen_varios_dias", params: { porDia: data.budgetPorDia, dias: data.planDays, tope: data.budget } }
      : { key: "ui.plan_margen_un_dia", params: { tope: data.budget } };
    var enMargen = shortfall > 0.005;
    headline = enMargen
      ? "Con " + elMargen + " no ha sido posible montar un plan que quepa en " +
        storeName + ", ni siquiera recortando raciones al máximo razonable. El plan más ajustado que se ha " +
        "podido construir necesita comprar " + achieved + " € (" + shortfall + " € más de lo disponible; " +
        "el uso real de ingredientes es de " + round2(attempt.total.cost) + " €, pero los paquetes que hay " +
        "que comprar cuestan más)."
      : "No ha sido posible completar todas las tomas dentro de " + elMargen +
        ", aunque el coste de compra final (" + achieved + " €) prácticamente lo alcanza — revisa el " +
        "tiempo de cocina o la preferencia de sabor.";
    headlineKey = enMargen ? "ui.plan_titular_presupuesto_imposible" : "ui.plan_titular_presupuesto_justo";
    headlineParams = enMargen
      ? { margen: margen, tienda: storeName, comprar: achieved, falta: shortfall, uso: round2(attempt.total.cost) }
      : { margen: margen, comprar: achieved };
  } else if (hasMacroIssue) {
    // Cabe en el dinero pero el dinero no llega para lo que hace falta comer
    // (2026-12-16): se dice con las cifras, no con el titular genérico.
    var compraHecha = round2(attempt.total.purchaseCost);
    var margenCorto = data.planDays > 1
      ? { key: "ui.plan_margen_varios_dias", params: { porDia: data.budgetPorDia, dias: data.planDays, tope: data.budget } }
      : { key: "ui.plan_margen_un_dia", params: { tope: data.budget } };
    headlineParams = {
      margen: margenCorto, comprar: compraHecha,
      kcal: Math.round(attempt.total.kcal), kcalObjetivo: Math.round(profile.calories),
      prot: Math.round(attempt.total.protein), protObjetivo: Math.round(profile.protein)
    };
    headlineKey = "ui.plan_titular_presupuesto_corto";
    var elMargenCorto = data.planDays > 1
      ? data.budgetPorDia + " € al día (en un plan de " + data.planDays + " días este día " +
        "puede llegar a " + data.budget + " €, porque los paquetes se reparten entre todos)"
      : data.budget + " € de presupuesto de compra";
    headline = "Con " + elMargenCorto + " no llega para todo lo que necesitas: el plan cabe en el dinero (" +
      compraHecha + " €), pero se queda en " + headlineParams.kcal + " kcal de " + headlineParams.kcalObjetivo +
      " y " + headlineParams.prot + " g de proteína de " + headlineParams.protObjetivo + ". Con más presupuesto el plan llega más cerca.";
  }

  return {
    status:      status,
    headline:    headline,
    headlineKey: headlineKey,
    headlineParams: headlineParams,
    tierUsed:    attempt.tier,
    store:       data.store,
    storeName:   storeName,
    relaxations: relaxations,
    violations:  attempt.violations,
    macroDelta: {
      kcal:    round1(attempt.total.kcal    - profile.calories),
      protein: round1(attempt.total.protein - profile.protein),
      carbs:   round1(attempt.total.carbs   - profile.carbs),
      fat:     round1(attempt.total.fat     - profile.fats)
    },
    budgetDelta: round2(attempt.total.purchaseCost - data.budget),
    budgetTrims: attempt.budgetTrims || 0,
    // Informativo/depuración únicamente (ver "Reserva de presupuesto para
    // diversidad" en la cabecera) -- budgetDelta de arriba SIGUE
    // comparando contra data.budget, nunca contra este valor.
    targetBudget: data.targetBudget
  };
}

// ── Contar al usuario lo que el informe ya sabe ──────────────────────────

/**
 * Traduce un `report` a texto, en el idioma de la pantalla, para la interfaz.
 *
 * Vive AQUÍ, pegado a quien escribe el informe, y no en `js/ui/`, por la
 * regla de "una cosa, un dueño": el motor es el único que sabe qué
 * prometió el plan y en qué falló, así que también dice cómo se cuenta.
 * La interfaz solo pinta la lista que salga de aquí.
 *
 * Existe porque estaba pasando justo lo contrario (medido el 2026-09-08):
 * el motor redactaba una explicación honesta -- "no ha sido posible montar
 * un plan que quepa en 8 €, el más ajustado necesita comprar 9,48 €" -- y
 * NADIE la pintaba. `report.headline`, `report.status`, `violations` y
 * `relaxations` no se leían en ningún fichero de `js/ui/`; `app.js` guarda
 * `lastGeneratedReport` y solo le saca `total` y `store`. El preset de 8 €
 * incumple algo el 100% de los días en los tres perfiles medidos, y el
 * usuario no veía ni una palabra de ello.
 *
 * El aviso de presupuesto NO se repite en la lista: cuando hay problema de
 * presupuesto, `headline` ya lo explica con las dos cifras que importan
 * (lo que cuesta comprar y lo que se usa de verdad), y repetirlo debajo
 * solo añade ruido.
 *
 * ── El idioma (2026-10-05) ──────────────────────────────────────────────
 * El informe llevaba el texto YA escrito en español, y salía así dentro de la
 * caja amarilla en una pantalla en ruso. Ahora el informe guarda claves y
 * números (`headlineKey`/`headlineParams`, `noteKey`/`noteParams`, y
 * `violations`, que ya eran datos) y las frases viven en js/i18n/*.js.
 * `headline` y `note` SIGUEN con su texto en español: son el repliegue de
 * esta función cuando no hay tablas cargadas (los tests que cargan solo el
 * motor) y lo que lee un informe viejo sin claves. `_planTexto` es quien
 * elige, y tests/plan-report.test.js comprueba que la clave en español y el
 * literal dicen exactamente lo mismo.
 *
 * @param {object} report - el `report` que devuelve generateDietPlan()
 * @returns {{ status: string, headline: string, avisos: string[], ajustes: string[] }}
 */
function describePlanReport(report) {
  if (!report) return { status: "unavailable", headline: "", avisos: [], ajustes: [] };

  function toma(key) {
    var def = MEAL_DEFS.filter(function (d) { return d.key === key; })[0];
    var castellano = def ? def.label : key;
    return (typeof tMeal === "function") ? tMeal(key, castellano) : castellano;
  }
  // La categoría ("desayuno", "snack") que nombra un aviso de «sin platos».
  function categoria(cat) {
    return (typeof tOr === "function") ? tOr("ui.plan_categoria_" + cat, cat) : cat;
  }
  // El nombre de un ingrediente, traducido al pintar y no antes.
  function ingrediente(nombre) {
    return (typeof tFood === "function") ? tFood(nombre) : nombre;
  }

  var avisos = [];
  (report.violations || []).forEach(function (v) {
    switch (v.type) {
      case "budget":
      case "budget_infeasible":
        // Ya lo cuenta `headline`, con más detalle del que cabe aquí.
        break;
      case "data_unavailable":
        avisos.push(_planTexto("ui.plan_aviso_sin_platos", { categoria: categoria(v.category) },
          "No hay platos disponibles para " + v.category + "."));
        break;
      case "menu_simplified":
        avisos.push(_planTexto("ui.plan_aviso_simplificado", { categoria: categoria(v.category) },
          "En " + v.category + " hubo que simplificar el plato para que cupiera en el presupuesto."));
        break;
      case "time":
        avisos.push(_planTexto("ui.plan_aviso_tiempo", { toma: toma(v.meal), min: v.exceededBy },
          toma(v.meal) + " necesita " + v.exceededBy + " min más de los que pediste."));
        break;
      case "cap25":
        avisos.push(_planTexto("ui.plan_aviso_tope25",
          { toma: toma(v.meal).toLowerCase(), item: ingrediente(v.item) },
          "Un ingrediente de " + toma(v.meal).toLowerCase() + " (" + v.item +
          ") aporta más del 25% de las calorías del día."));
        break;
      case "calories":
        avisos.push(_planTexto("ui.plan_aviso_calorias", { pct: v.deltaPct },
          "Las calorías del día se desvían un " + v.deltaPct + "% del objetivo."));
        break;
      case "protein":
        avisos.push(_planTexto("ui.plan_aviso_proteina", { g: v.deltaG },
          "Faltan " + v.deltaG + " g de proteína para llegar al objetivo del día."));
        break;
      default:
        // Un tipo nuevo no puede desaparecer en silencio: se enseña crudo.
        avisos.push(_planTexto("ui.plan_aviso_desconocido", { tipo: v.type },
          "Aviso sin describir: " + v.type + "."));
    }
  });

  var ajustes = (report.relaxations || []).map(function (r) {
    return r.noteKey ? _planTexto(r.noteKey, r.noteParams, r.note) : r.note;
  }).filter(function (n) { return !!n; });

  // «Sin tienda» (2026-10-31, Ajustes): el titular que nombra la tienda («que
  // quepa en Mercadona») tiene su versión que no la nombra.
  var claveTitular = report.headlineKey;
  if (claveTitular === "ui.plan_titular_presupuesto_imposible" && typeof modoSinTienda === "function" && modoSinTienda()) {
    claveTitular = "ui.plan_titular_presupuesto_imposible_sin_tienda";
  }

  return {
    status: report.status,
    headline: claveTitular
      ? _planTexto(claveTitular, report.headlineParams, report.headline || "")
      : (report.headline || ""),
    avisos: avisos,
    ajustes: ajustes
  };
}

/**
 * Una frase del informe en el idioma de la pantalla: la clave con sus
 * parámetros, o `castellano` (el literal de siempre) si no hay tablas.
 *
 * Sin `tFormat` -- los tests que cargan solo el motor, sin js/core/i18n.js --
 * se devuelve el español, que es lo que el informe decía antes de tener
 * claves. Con `tFormat`, sale en el idioma elegido; y si la clave no existe en
 * ninguna tabla, `t()` devuelve la clave misma para que SE VEA.
 *
 * @param {string} clave
 * @param {object} params
 * @param {string} castellano
 * @returns {string}
 */
function _planTexto(clave, params, castellano) {
  if (typeof tFormat !== "function") return castellano;
  return tFormat(clave, params);
}

// ── Rebalanceador (sin cambios respecto a la versión anterior) ────────────

/**
 * Ajusta iterativamente el plan para acercarlo a los objetivos de
 * proteína y calorías del perfil, sin añadir platos nuevos.
 *
 * @param {object[]} meals
 * @param {object}   profile
 * @returns {{ kcal, protein, carbs, fat, cost }}
 */
function rebalancePlan(meals, profile) {
  var loops = 0;
  var factorTope = (typeof factorDeTopes === "function") ? factorDeTopes(profile.calories) : 1;

  while (loops < 12) {
    loops++;
    var total = sumMeals(meals);
    var pGap  = profile.protein  - total.protein;
    var cGap  = profile.carbs    - total.carbs;
    var kGap  = profile.calories - total.kcal;

    if (Math.abs(kGap) < 150 && pGap < 18 && cGap < 30) break;

    var lunch  = meals.find(function (m) { return m.key === "lunch";  });
    var dinner = meals.find(function (m) { return m.key === "dinner"; });

    if (pGap > 15 && lunch)  scaleMainProteinUp(lunch,  Math.min(40, pGap * 2), factorTope);
    if (pGap > 25 && dinner) scaleMainProteinUp(dinner, Math.min(40, (pGap - 15) * 2), factorTope);

    if (cGap > 25) {
      // El hidrato de verdad (arroz, pasta, pan), no la primera fila con algo
      // de hidratos, que podía ser el pollo empanado (2026-12-16). En la
      // comida, y si ya está en su tope, en la cena.
      var esHidrato = function (i) { return esHidratoDelPlato(i, HIDRATO_DOMINANTE); };
      var carbItem = null;
      [lunch, dinner].forEach(function (m) {
        if (carbItem || !m) return;
        carbItem = m.items.filter(esHidrato).filter(function (i) {
          var tope = (typeof topePorToma === "function") ? topePorToma(i.name, factorTope) : null;
          return !tope || i.grams < tope;
        })[0] || null;
      });
      if (carbItem) scaleItemUp(carbItem, Math.min(60, cGap * 1.5), factorTope);
    }

    if (kGap < -180) {
      var richest = meals.slice().sort(function (a, b) {
        return getMealTotals(b).kcal - getMealTotals(a).kcal;
      })[0];
      removeLeastUsefulItem(richest);
    }

    meals.forEach(function (m) {
      mergeDuplicateFoods(m);
      m.total = getMealTotals(m);
      m.spent = round2(spentMeal(m));
      m.prep  = estimateMealPrep(m);
    });
  }

  return sumMeals(meals);
}

// ── Funciones de escala (sin cambios respecto a la versión anterior) ──────

function scaleMainProteinUp(meal, addProteins, factorTope) {
  var best = null;
  var bestRatio = 0;
  meal.items.forEach(function (item) {
    if (item.grams <= 0) return;
    // Lo que ya está en su tope de la toma no sube más (2026-11-06).
    var tope = (typeof topePorToma === "function") ? topePorToma(item.name, factorTope) : null;
    if (tope && tope <= item.grams) return;
    // Lo más proteico POR KCAL, y solo lo que es sobre todo proteína
    // (2026-12-16). Por gramo ganaba la legumbre o la pasta de un plato sin
    // carne, y subir proteína traía el doble de hidratos: definición de
    // mujer, de 1,20 a 1,44 veces sus hidratos en este paso.
    if (!(item.kcal > 0) || !(item.protein * 4 >= PROTEINA_DOMINANTE * item.kcal)) return;
    var ratio = item.protein / item.kcal;
    if (ratio > bestRatio) { bestRatio = ratio; best = item; }
  });
  if (!best || best.grams >= 350) return;

  var porGramo = best.protein / best.grams;
  var addG = Math.min(60, Math.round(addProteins / Math.max(porGramo, 0.01)));
  scaleItemUp(best, addG, factorTope);
}

function scaleItemUp(item, addGrams, factorTope) {
  if (!item || item.grams <= 0) return;
  // Nunca por encima de lo que se come en una toma (topePorToma, dish-selector.js).
  var tope = (typeof topePorToma === "function") ? topePorToma(item.name, factorTope) : null;
  if (tope) addGrams = Math.min(addGrams, tope - item.grams);
  if (!(addGrams > 0)) return;
  var factor = (item.grams + addGrams) / item.grams;
  item.grams   = Math.round(item.grams * factor);
  item.kcal    = round1(item.kcal    * factor);
  item.protein = round1(item.protein * factor);
  item.carbs   = round1(item.carbs   * factor);
  item.fat     = round1(item.fat     * factor);
  item.cost    = round2(item.cost    * factor);
}

// ── Per-meal editing (2026-08-20g) ─────────────────────────────────────────

/**
 * Re-elige UN plato para UNA toma concreta de un plan de PLATO ya
 * CONFIRMADO (entry de pantry.js, no un plan recién generado) — "cambiar
 * este plato" sin regenerar los otros 4. A diferencia de
 * generateDietPlanTiered()/attemptPlanAtTier() (que construyen las 5
 * tomas juntas, en orden, acumulando estado compartido conforme avanzan),
 * esto opera sobre UNA sola toma dentro de un día que ya existe y cuyas
 * otras 4 tomas son un HECHO, no una estimación futura:
 *
 *   - target: los macros que la toma reemplazada YA tenía
 *     (oldMeal.total) — no se re-deriva del perfil calórico original (no
 *     se persiste con la entry), así que "cambiar este plato" significa
 *     "un plato distinto con un papel nutricional similar al que ya
 *     cumplía esta toma", no "recalcular desde cero contra el perfil".
 *   - mealCap: el presupuesto REAL que queda hoy
 *     (entry.budget − coste de compra real de las otras 4 tomas, ya
 *     fijas, vía computeDayPurchaseCost) — más preciso que la reserva
 *     estimada de attemptPlanAtTier durante la generación original,
 *     porque aquí las otras tomas ya no son mínimos futuros, son un
 *     coste conocido.
 *   - targetSpend: cuota orientativa de ESTA categoría sobre
 *     entry.budget (mismo ratio que MEAL_DEFS usa siempre) — deliberadamente
 *     MENOR que mealCap cuando sobra presupuesto, para que
 *     isBudgetTight() (dish-selector.js) no fuerce el modo "solo
 *     proteína/€" en cuanto haya margen real.
 *   - committedGrams/usedState: reconstruidos de las OTRAS 4 tomas
 *     (incluyendo la propia toma que se va a reemplazar en usedState, no
 *     en committedGrams — así diversityScore la penaliza sin excluirla
 *     por completo, mismo criterio de "reroll" que el resto del motor;
 *     nunca hay garantía absoluta de plato distinto, igual que
 *     "Generar plan" tampoco la da).
 *   - tier: prueba 0..MAX_RELAXATION_TIER igual que attemptPlanAtTier,
 *     hasta encontrar un candidato o agotar la escalera.
 *
 * Requiere que la entry se haya guardado con dayOptions (savePlanForToday/
 * replacePendingMealsForToday, 2026-08-20g) y que buildMealFromDish()
 * hubiera poblado dishName/mainProt/taste/total en su momento — entradas
 * más antiguas simplemente no tienen estos campos; el llamador
 * (render-pantry.js) comprueba esto ANTES de ofrecer la acción, no aquí.
 *
 * @param {object} entry - entry de pantryHistory, type "dish" (nunca "nocook")
 * @param {string} mealKey - "breakfast"|"lunch"|"dinner"|"snack"|"snack2"
 * @param {object|null} pantryState - snapshot de getPantryState(), o null
 * @returns {{ meal:object, tier:number }|{ error:string }}
 */
function regenerateSingleMeal(entry, mealKey, pantryState, opciones) {
  var def = MEAL_DEFS.find(function (d) { return d.key === mealKey; });
  if (!def) return { error: "unknown_meal_key" };

  var oldMeal = (entry.meals || []).find(function (m) { return m.key === mealKey; });
  if (!oldMeal) return { error: "meal_not_found" };
  if (oldMeal.cooked) return { error: "meal_already_cooked" };
  if (!oldMeal.total || typeof entry.budget !== "number") return { error: "missing_data" };

  var otherMeals = entry.meals.filter(function (m) { return m.key !== mealKey; });
  var store = entry.store || DEFAULT_STORE_ID;

  // usedState incluye las 5 tomas (la vieja incluida, ver cabecera) —
  // entries guardadas ANTES de esta sesión no tienen dishName/mainProt/
  // taste, se ignoran en silencio (mismo criterio que el resto del motor
  // ante datos ausentes, nunca "undefined" contaminando la diversidad).
  var usedState = { usedNames: [], usedProts: [], usedTastes: [] };
  entry.meals.forEach(function (m) {
    if (typeof m.dishName === "string") usedState.usedNames.push(m.dishName);
    if (typeof m.mainProt === "string") usedState.usedProts.push(m.mainProt);
    if (typeof m.taste === "string")    usedState.usedTastes.push(m.taste);
  });

  // committedGrams SOLO de las otras 4 (ya fijas) — la toma que se va a
  // reemplazar no debe "reservarse" a sí misma.
  var committedGrams = {};
  var otherMealsForCost = otherMeals.map(function (m) {
    var items = (m.items || []).map(function (it) { return { name: it.name, grams: it.requiredGrams }; });
    return { items: items };
  });
  otherMealsForCost.forEach(function (m) { addItemsToPurchaseState(committedGrams, m.items); });

  var otherCost = computeDayPurchaseCost(otherMealsForCost, store, pantryState).purchaseCost;
  var soloDespensa = !!(opciones && opciones.soloDespensa);
  // Solo con lo que hay en casa (2026-11-04): tope de compra 0 (ver
  // _elegirSinComprar).
  var mealCap = soloDespensa ? 0 : Math.max(0, round2(entry.budget - otherCost));
  var targetSpend = round2(entry.budget * def.ratio);

  var target = { kcal: oldMeal.total.kcal, protein: oldMeal.total.protein, carbs: oldMeal.total.carbs, fat: oldMeal.total.fat };
  var data = {
    // Los minutos de ESTA toma si la entrada se guardó con la marca del tiempo
    // de cada toma (2026-10-31); si no, los del día.
    cookTime: tiempoDeLaToma(entry, mealKey) || 999,
    taste:    typeof entry.taste === "string" ? entry.taste : "mixed",
    store:    store
  };

  if (soloDespensa) {
    return _elegirSinComprar(def, data, usedState, target, store, targetSpend, committedGrams, pantryState, oldMeal.dishName);
  }

  for (var tier = 0; tier <= MAX_RELAXATION_TIER; tier++) {
    var pick = pickDish(def.category, data, usedState, tier, mealCap, target, store, targetSpend, committedGrams, pantryState);
    if (pick.dish) {
      var meal = buildMealFromDish(pick.dish, def.key, def.label, target, store, pick.scaleFactor);
      return { meal: meal, tier: tier };
    }
  }

  return { error: "no_alternative_found" };
}

/**
 * «Cambiar» con lo que hay en casa (2026-11-04). El dueño: «на перекус было два
 * банана, я нажал заменить и мне сразу предложило что-то новое из магазина…
 * чтобы заменялось на что-то из кладовой, а если нельзя, то уже спрашивало».
 * Es pickDish con un tope de compra de 0 €: solo caben platos cuyo coste de
 * compra marginal es 0, es decir, que salen enteros de la despensa (y de lo que
 * sobra de los envases que ya compran las demás tomas). Ni un plato encogido
 * para que quepa (las macros se irían) ni el mismo plato que había.
 * @returns {{ meal:object, tier:number, deLaDespensa:true }|{ error:"sin_despensa" }}
 */
function _elegirSinComprar(def, data, usedState, target, store, targetSpend, committedGrams, pantryState, platoViejo) {
  if (!pantryState || !Object.keys(pantryState).length) return { error: "sin_despensa" };
  for (var tier = 0; tier <= MAX_RELAXATION_TIER; tier++) {
    var pick = pickDish(def.category, data, usedState, tier, 0, target, store, targetSpend, committedGrams, pantryState);
    if (pick.dish && !pick.simplified && pick.dish.name !== platoViejo) {
      var meal = buildMealFromDish(pick.dish, def.key, def.label, target, store, pick.scaleFactor);
      return { meal: meal, tier: tier, deLaDespensa: true };
    }
  }
  return { error: "sin_despensa" };
}

/**
 * "Cambiar SOLO esta toma" en el plan RECIÉN GENERADO (todavía sin
 * confirmar), a diferencia de regenerateSingleMeal() que opera sobre una
 * entry ya guardada. Mismo criterio: se apunta a los macros que la toma ya
 * tenía (`oldMeal.total`), se penaliza el plato actual en `usedState` (sin
 * excluirlo del todo, es un "reroll") y se respeta el presupuesto real que
 * queda hoy (budget − coste de compra de las otras 4 tomas). No muta
 * `meals`: devuelve el `meal` nuevo y quien llama lo sustituye.
 *
 * @param {object[]} meals - result.meals de generateDietPlan() (items con `grams`)
 * @param {string} mealKey - "breakfast"|"lunch"|"dinner"|"snack"|"snack2"
 * @param {{budget:number, cookTime?:number, cookTimeCadaToma?:boolean, cookTimePorToma?:object, taste?:string}} dayOptions - lastGeneratedDayOptions (app.js)
 * @param {string} [storeId]
 * @param {object|null} [pantryState] - snapshot de getPantryState(), o null
 * @returns {{ meal:object, tier:number }|{ error:string }}
 */
function regeneratePlanMeal(meals, mealKey, dayOptions, storeId, pantryState) {
  var def = MEAL_DEFS.find(function (d) { return d.key === mealKey; });
  if (!def) return { error: "unknown_meal_key" };
  if (!Array.isArray(meals)) return { error: "meal_not_found" };

  var oldMeal = meals.find(function (m) { return m.key === mealKey; });
  if (!oldMeal || !oldMeal.total) return { error: "meal_not_found" };

  var budget = (dayOptions && typeof dayOptions.budget === "number") ? dayOptions.budget : Infinity;
  var store = storeId || DEFAULT_STORE_ID;

  var usedState = { usedNames: [], usedProts: [], usedTastes: [] };
  meals.forEach(function (m) {
    if (typeof m.dishName === "string") usedState.usedNames.push(m.dishName);
    if (typeof m.mainProt === "string") usedState.usedProts.push(m.mainProt);
    if (typeof m.taste === "string")    usedState.usedTastes.push(m.taste);
  });

  var committedGrams = {};
  var otherMealsForCost = meals
    .filter(function (m) { return m.key !== mealKey; })
    .map(function (m) {
      return { items: (m.items || []).map(function (it) { return { name: it.name, grams: it.grams }; }) };
    });
  otherMealsForCost.forEach(function (m) { addItemsToPurchaseState(committedGrams, m.items); });

  var mealCap = budget === Infinity
    ? Infinity
    : Math.max(0, round2(budget - computeDayPurchaseCost(otherMealsForCost, store, pantryState).purchaseCost));
  var targetSpend = budget === Infinity ? mealCap : round2(budget * def.ratio);

  var target = { kcal: oldMeal.total.kcal, protein: oldMeal.total.protein, carbs: oldMeal.total.carbs, fat: oldMeal.total.fat };
  var data = {
    // Con la marca del tiempo de cada toma, los de esta (tiempoDeLaToma).
    cookTime: tiempoDeLaToma(dayOptions, mealKey) || 999,
    taste:    (dayOptions && typeof dayOptions.taste === "string") ? dayOptions.taste : "mixed",
    store:    store,
    // Para que pickDish() aplique la regla de "makeAhead" también al
    // re-elegir UNA toma: sin estos, un re-roll de desayuno del día 1
    // podría traer overnight oats. Ausentes (llamador viejo) -> se comporta
    // como día 1 de plan de 1 día, que es el lado seguro.
    planDays: (dayOptions && typeof dayOptions.planDays === "number") ? dayOptions.planDays : 1,
    dayIndex: (dayOptions && typeof dayOptions.dayIndex === "number") ? dayOptions.dayIndex : 0
  };

  // Primero con lo que hay en casa, si lo pide quien llama (2026-11-04).
  if (dayOptions && dayOptions.soloDespensa) {
    return _elegirSinComprar(def, data, usedState, target, store, targetSpend, committedGrams, pantryState, oldMeal.dishName);
  }

  for (var tier = 0; tier <= MAX_RELAXATION_TIER; tier++) {
    var pick = pickDish(def.category, data, usedState, tier, mealCap, target, store, targetSpend, committedGrams, pantryState);
    if (pick.dish) {
      return { meal: buildMealFromDish(pick.dish, def.key, def.label, target, store, pick.scaleFactor), tier: tier };
    }
  }

  return { error: "no_alternative_found" };
}