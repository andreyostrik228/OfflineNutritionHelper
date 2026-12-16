/**
 * js/engine/dish-selector.js
 * ─────────────────────────────────────────────────────────────────────────
 * Motor de selección de platos: presupuesto ESTRICTO + diversidad.
 *
 * Rediseño del sistema de presupuesto (ver STATE.md): el presupuesto ya NO
 * es un filtro con margen oculto ni una restricción que se relaja al no
 * encontrar candidatos. Es un tope duro que nunca se supera a propósito.
 * Cuando no hay ningún plato dentro del tope, el sistema busca activamente
 * alternativas más baratas antes de rendirse — nunca sube el tope.
 *
 * Filosofía del presupuesto: techo de gasto disponible, NO objetivo de
 * ahorro. maxCost es siempre un límite duro; targetSpend es la cuota
 * orientativa de la toma (presupuesto diario × ratio calórico). Con
 * margen (modo allocation) se prioriza ajuste de macros + diversidad +
 * uso razonable de la cuota; con presupuesto ajustado (modo efficiency)
 * se mantiene proteína/€ como criterio principal.
 *
 * Cascada de selección para una toma (ver pickDish):
 *   1. Candidatos que cumplen tiempo/sabor del tier de relajación Y caben
 *      en el tope de esta toma → elegir según modo de presupuesto (ver
 *      scoreDishForSelection).
 *   2. Si ninguno cabe: buscar en TODA la categoría (ignorando tiempo y
 *      sabor, nunca el presupuesto) el mejor candidato que quepa (o el más
 *      barato si el presupuesto está ajustado).
 *   3. Si ni el más barato cabe a ración normal: reducir su ración
 *      ("simplificar el menú") hasta un mínimo razonable para intentar
 *      que quepa.
 *   4. Si ni así cabe: esta toma es irresoluble a este tope concreto.
 *      plan-generator.js decide si subir de tier (relajar tiempo/sabor,
 *      nunca presupuesto) o, en última instancia, reportarlo como
 *      inviable con el mínimo real necesario.
 *
 * El coste de un plato ya NO viene de un campo fabricado (dish.cost
 * repartido por cuota de masa). Viene de sumar precio×gramos de cada
 * ingrediente visible en la tienda activa, vía js/core/pricing.js — lo que
 * hace que cambiar de supermercado sea automático en cuanto exista su
 * catálogo, sin tocar este archivo.
 *
 * ── Presupuesto: coste de compra MARGINAL, no usageCost (2026-08-08b) ────
 * Antes de este rediseño, la cascada decidía "¿cabe en el presupuesto de
 * esta toma?" mirando usageCost (estimateScaledCost: precio × gramos que
 * se usarían) — una heurística razonable pero que ignoraba por completo el
 * empaquetado: un plato con usageCost bajo (23g de un ingrediente) podía
 * en realidad obligar a comprar un envase entero caro (250g), mientras que
 * otro con usageCost más alto pero de envase pequeño resultaba más barato
 * de comprar de verdad. Solo DESPUÉS de construir el día entero se
 * comprobaba el coste de compra real (plan-generator.js,
 * enforcePurchaseBudgetCap) — la cascada nunca elegía pensando en eso.
 *
 * Ahora la cascada pregunta el coste de compra MARGINAL de cada candidato
 * (js/core/budget.js, estimateDishMarginalPurchaseCost): cuánto SUMA este
 * plato a lo que ya se va a comprar hoy, dado (a) lo que ya comprometieron
 * las tomas anteriores de este mismo día (`committedGrams`, para que un
 * ingrediente ya "pagado" en el desayuno no vuelva a costar en la cena si
 * el mismo paquete todavía cubre lo que hace falta) y (b) la despensa real
 * (`pantryState`, sobras de compras anteriores). usageCost sigue
 * calculándose y mostrándose (proteinPerEuro, informativo/desempate
 * secundario) pero YA NO decide qué cabe en el presupuesto — eso es
 * exclusivamente el coste de compra marginal. enforcePurchaseBudgetCap
 * (plan-generator.js) sigue existiendo como red de seguridad final sobre
 * el día completo — este rediseño hace que la cascada intente acertar
 * DESDE EL PRINCIPIO, no que dependa solo de recortar después.
 *
 * Depende de:
 *   js/data/dishes.js       (DISH_DB)
 *   js/core/utils.js        (round1, round2)
 *   js/core/meal-helpers.js (getMealTotals, spentMeal, estimateMealPrep,
 *                            mergeDuplicateFoods, addFood)
 *   js/core/pricing.js      (resolveIngredientPrice, priceDishAtStore,
 *                            proteinPerEuro, DEFAULT_STORE_ID)
 *   js/core/budget.js       (estimateDishMarginalPurchaseCost,
 *                            estimateItemsMarginalPurchaseCost) — el coste
 *                            de compra marginal, ver arriba
 *   js/core/nutrition.js    (computeDishIngredientNutrition) — kcal/
 *                            protein/carbs/fat REALES por ingrediente
 *                            cuando existen, en vez de repartir el total
 *                            del plato por cuota de gramos (2026-08-13d,
 *                            ver cabecera de ese archivo)
 *
 * Expone (globales):
 *   RELAXATION_TIERS, MAX_RELAXATION_TIER, resolveTier(tier)
 *   MIN_PORTION_SCALE
 *   estimateScaledCost(dish, target, storeId) — usageCost a escala de
 *     ración; ya NO decide el presupuesto (ver arriba), queda como utilidad
 *     informativa/de escala, sin llamadores internos activos
 *   estimateMinMealCost(category, storeId, target) — usageCost, sin
 *     llamadores internos activos (ver estimateScaledCost)
 *   estimateAbsoluteMinMealCost(category, storeId) — usageCost, sin
 *     llamadores internos activos; sustituida en la reserva de
 *     plan-generator.js por estimateAbsoluteMinPurchaseCost (ver abajo)
 *   estimateScaledPurchaseImpact(dish, target, storeId, committedGrams, pantryState)
 *     → { scaleFactor, marginalCost } — el número que SÍ decide el
 *     presupuesto ahora
 *   estimateAbsoluteMinPurchaseCost(category, storeId) — reserva
 *     conservadora (compra en solitario, sin despensa ni comprometidos) para
 *     el lookahead de tomas siguientes en plan-generator.js
 *   pickDish(category, data, usedState, tier, maxCost, target, storeId,
 *     targetSpend, committedGrams, pantryState)
 *     → { dish, scaleFactor, simplified, reason, minPossibleCost }
 *   buildMealFromDish(dish, mealKey, mealLabel, target, storeId, forcedScaleFactor)
 *   buildPlaceholderDish(category)
 *   enforce25PercentRule(meals, totalKcal, capFraction)
 *   findCapViolations(meals, totalKcal, capFraction)
 * ─────────────────────────────────────────────────────────────────────────
 */

// ── Escalera de relajación de restricciones NO presupuestarias ─────────────

/**
 * El presupuesto YA NO está en esta escalera — nunca se relaja. Solo
 * tiempo, sabor y el tope del 25% por ítem se relajan, y solo cuando ni
 * siquiera la cascada de presupuesto (barato → más barato de la categoría
 * → ración reducida) encuentra nada para una toma bajo las restricciones
 * de tiempo/sabor del tier actual.
 */
var RELAXATION_TIERS = [
  { label: "exact",        respectTaste: true,  prepAdd: 0,        cap25: 0.25 }, // Tier 0
  { label: "relax-taste",  respectTaste: false, prepAdd: 0,        cap25: 0.25 }, // Tier 1
  { label: "relax-time",   respectTaste: false, prepAdd: 15,       cap25: 0.25 }, // Tier 2
  { label: "relax-more",   respectTaste: false, prepAdd: 30,       cap25: 0.30 }, // Tier 3
  { label: "relax-cap",    respectTaste: false, prepAdd: Infinity, cap25: 0.35 }  // Tier 4 (máxima relajación NO presupuestaria)
];

var MAX_RELAXATION_TIER = RELAXATION_TIERS.length - 1;

/**
 * Suelo absoluto de escalado de ración cuando se simplifica el menú por
 * presupuesto. Por debajo de esto la ración deja de ser nutricionalmente
 * razonable, así que se prefiere declarar la toma irresoluble antes que
 * servir un plato simbólico.
 */
var MIN_PORTION_SCALE = 0.35;

/**
 * Techo de escalado de ración al ajustar un plato al objetivo calórico de
 * la toma (buildMealFromDish, finalizePick, estimateScaledCost). Subido de
 * 1.35 a 1.5 junto con el 5º bloque (segundo snack) en MEAL_DEFS — juntos
 * amplían el techo calórico diario alcanzable para objetivos de volumen
 * altos, que antes quedaban estructuralmente muy por debajo del objetivo
 * (ver auditoría: gaps de 600-1400 kcal en perfiles de volumen).
 */
/**
 * Peso del sesgo de cocina. Medido, no elegido a ojo (80 planes x 3
 * repeticiones por peso, comida española sobre el total de tomas):
 *
 *   peso     españolas   error kcal   violaciones
 *      0        5,1%        2,8%          2
 *   1000       10,2%        3,2%          3
 *   1500       13,5%        3,0%          0     <- elegido
 *   2500       16,8%        3,0%          7
 *   4000       26,9%        2,4%          9
 *
 * 1500 porque es donde el efecto ya es claro (5,1% -> 13,5%, dos veces y
 * media) sin coste: el error de kcal no se mueve y las violaciones no
 * suben. A partir de 2500 sí suben, y el trato deja de compensar.
 *
 * ⚠️ EL TECHO LO PONE EL CATÁLOGO, NO ESTE NÚMERO. Solo 25 de 334 platos
 * son españoles (7,5%), y 9 son "Jamón serrano con algo". Ni con un peso
 * enorme puede la app sentirse española: para eso hay que ESCRIBIR platos
 * españoles. Subir esto en busca de más no funcionará, solo romperá
 * macros.
 */
var CUISINE_BIAS_WEIGHT = 1500;

/**
 * Peso del empujón por caducidad. Ver la nota larga en
 * scoreDishForSelection para la medición y para la conclusión anterior
 * que esto corrige. En la rama `tight` se usa a un cuarto, por el mismo
 * motivo que el sesgo de cocina: allí la escala entera es cinco veces
 * menor.
 */
var EXPIRY_BIAS_WEIGHT = 2500;

var MAX_PORTION_SCALE = 1.5;

// ── Lo más que se come de un ingrediente en UNA toma (2026-11-06) ────────
// El dueño: «чтобы каждый план был идеальный и логичный», y elegido entre
// dos caminos: «рис 300 г + хлеб + фрукт вместо 540 г риса». Medido antes:
// el 23,7% de 1.080 tomas llevaba algo de más (600 g de lentejas, 5 huevos,
// 750 g de patata, 630 g de pasta). El tope de applyPortionSanity era del DÍA
// (2,5 veces la mayor ración curada) y nada impedía que cayera todo en una
// comida; además rebalancePlan subía la proteína hasta 350 g por toma.
//
// El tope por toma sale del mismo dato que el del día: la mayor ración que
// pide una receta de dishes.js, por PORCION_TOMA_MULT. 1,25 deja crecer una
// receta para quien come mucho (de 250 g de lentejas a 312) sin llegar a lo
// que no se come nadie. Lo que falte de kcal lo pone un acompañamiento (pan,
// fruta, yogur: anadirGuarniciones, plan-generator.js), no el mismo plato.
var PORCION_TOMA_MULT = 1.25;
var _topesPorToma = null;

// Quien come mucho come algo más de cada cosa, pero no en proporción: por
// encima de TOPE_KCAL_REF el tope crece con la raíz (a 3.800 kcal, x1,21: el
// arroz de 350 a 424 g). Lo demás lo ponen los acompañamientos.
var TOPE_KCAL_REF = 2600;

/**
 * La escala de un plato sin que ningún ingrediente pase de su tope de la toma:
 * el plato entero se queda en esa escala, con sus proporciones.
 * @param {object} dish
 * @param {number} scale
 * @param {number} [factor] - factorDeTopes del día
 * @returns {number}
 */
function escalaConTopes(dish, scale, factor) {
  var s = scale;
  ((dish && dish.items) || []).forEach(function (ing) {
    var tope = topePorToma(ing.name, factor);
    if (tope && ing.g > 0 && tope < ing.g * s) s = tope / ing.g;
  });
  return s;
}

/** Cuánto crece el tope de la toma con las kcal del día. */
function factorDeTopes(kcalDia) {
  return (TOPE_KCAL_REF < kcalDia) ? Math.sqrt(kcalDia / TOPE_KCAL_REF) : 1;
}

/**
 * Gramos de un ingrediente que caben en UNA toma, o null si ninguna receta
 * lo lleva (entonces no hay dato del que sacar un tope).
 * @param {string} name
 * @param {number} [factor] - factorDeTopes del día; sin él, 1
 * @returns {number|null}
 */
function topePorToma(name, factor) {
  if (!_topesPorToma) {
    var mayor = {};
    if (typeof DISH_DB !== "undefined") {
      DISH_DB.forEach(function (dish) {
        (dish.items || []).forEach(function (it) {
          mayor[it.name] = Math.max(mayor[it.name] || 0, it.g || 0);
        });
      });
    }
    _topesPorToma = {};
    Object.keys(mayor).forEach(function (n) { _topesPorToma[n] = Math.round(mayor[n] * PORCION_TOMA_MULT); });
  }
  var base = _topesPorToma[name];
  if (!base) return null;
  return (1 < factor) ? Math.round(base * factor) : base;
}

/**
 * Por debajo de este ratio maxCost / referencia, el presupuesto de la toma
 * se considera ajustado y se prioriza eficiencia proteína/€ (comportamiento
 * heredado). Por encima, hay margen para usar la cuota orientativa.
 */
var BUDGET_SLACK_TIGHT_THRESHOLD = 1.35;

/**
 * Resuelve un índice de tier (posiblemente fuera de rango o indefinido)
 * al objeto de relajación correspondiente, siempre válido.
 * @param {number} tier
 * @returns {object} - entrada de RELAXATION_TIERS
 */
function resolveTier(tier) {
  var idx = (typeof tier === "number" && isFinite(tier)) ? tier : 0;
  idx = Math.max(0, Math.min(idx, MAX_RELAXATION_TIER));
  return RELAXATION_TIERS[idx];
}

// ── Filtro por tiempo/sabor (el presupuesto se trata aparte, más abajo) ────

/**
 * Devuelve platos de DISH_DB de una categoría que cumplen tiempo y sabor
 * bajo el nivel de relajación indicado. NO filtra por presupuesto — eso lo
 * hace pickDish() explícitamente, en varias fases.
 *
 * @param {string} category
 * @param {number} maxPrep  - minutos máximos de preparación (sin relajar)
 * @param {string} taste    - preferencia global "sweet"|"savory"|"mixed"
 * @param {object} relax    - entrada de RELAXATION_TIERS
 * @param {boolean} [allowMakeAhead] - si NO es true, se descartan los platos
 *   `makeAhead` (los que hay que dejar hechos la noche anterior). pickDish()
 *   lo pone a true solo en el día 2+ de un plan de varios días.
 * @returns {object[]}
 */
function filterDishesByTimeTaste(category, maxPrep, taste, relax, allowMakeAhead) {
  var effectivePrep = isFinite(relax.prepAdd) ? maxPrep + relax.prepAdd : Infinity;

  var dislikes = (typeof getDislikes === "function") ? getDislikes() : [];

  return DISH_DB.filter(function (dish) {
    if (dish.category !== category) return false;
    if (isFinite(effectivePrep) && dish.prep > effectivePrep) return false;
    if (relax.respectTaste) {
      if (taste === "sweet"  && dish.taste === "savory" && category === "desayuno") return false;
      if (taste === "savory" && dish.taste === "sweet"  && category === "cena")     return false;
    }

    // "No me gusta": se descarta el plato entero si CUALQUIER ingrediente
    // suyo casa con la lista. Va aquí, en el filtro de candidatos, y NO en
    // scoreDishForSelection() -- una preferencia se respeta, no se pondera:
    // si entrase en la puntuación, un plato con cebolla podría ganar igual
    // por ser barato, que es justo lo que el usuario ha pedido evitar.
    //
    // Ojo: esto NO es un filtro de alérgenos, y `dishes.js` no tiene datos
    // de alérgenos con los que serlo (81 roles genéricos, sin SKU). El modo
    // platos no puede afirmar seguridad frente a alergias -- ver la
    // cabecera de js/core/preferences.js.
    if (dislikes.length && typeof matchesDislike === "function") {
      if (dish.items && dish.items.some(function (item) { return matchesDislike(item.name, dislikes); })) {
        return false;
      }
      if (matchesDislike(dish.name, dislikes)) return false;
    }

    // Equipo y dificultad (2026-08-26). Preferencias BLANDAS igual que
    // dislikes: un plato sin instrucciones no se filtra nunca, y durante
    // el piloto eso son 316 de 334. Van también en el filtro de
    // candidatos, no en la puntuación -- "no tengo horno" no es algo que
    // se pueda compensar con que el plato sea barato.
    if (typeof canCookWithEquipment === "function" && !canCookWithEquipment(dish)) return false;
    if (typeof isWithinDifficulty === "function" && !isWithinDifficulty(dish)) return false;

    // Platos que hay que dejar hechos la noche anterior (overnight oats):
    // fuera salvo que quien llama lo permita explícitamente (día 2+ de un
    // plan de varios). Filtro DURO, sin caída al pool completo: en un plan
    // de 1 día no hay ningún caso en que quieras uno, y desayuno tiene
    // platos de sobra.
    if (allowMakeAhead !== true && typeof isMakeAheadDish === "function" && isMakeAheadDish(dish)) {
      return false;
    }

    return true;
  });
}

// ── Coste estimado a la escala que realmente se serviría ────────────────────

/**
 * Estima el coste de un plato a la escala con la que se serviría para
 * acercarse al objetivo calórico de la toma (misma lógica de escalado que
 * buildMealFromDish, para que la comprobación de presupuesto sea realista
 * y no solo mire el coste "de catálogo" del plato a ración base.
 *
 * @param {object} dish
 * @param {object} target   - { kcal, ... } objetivo de la toma
 * @param {string} storeId
 * @returns {{ cost:number, scaleFactor:number, nativeCost:number }}
 */
function estimateScaledCost(dish, target, storeId) {
  var priced = priceDishAtStore(dish, storeId);
  var rawScale = target.kcal / Math.max(dish.kcal, 1);
  var scaleFactor = Math.min(MAX_PORTION_SCALE, Math.max(0.70, rawScale));
  return { cost: round2(priced.cost * scaleFactor), scaleFactor: scaleFactor, nativeCost: priced.cost };
}

/**
 * Quita de una lista los platos con algún ingrediente (o nombre) de la lista
 * "no me gusta" — el mismo criterio que filterDishesByTimeTaste(). Si no
 * queda ninguno, devuelve la lista tal cual: antes un plato que no gusta
 * que dejar la toma vacía.
 *
 * @param {object[]} dishes
 * @returns {object[]}
 */
function _sinPlatosNoGustados(dishes) {
  var dislikes = (typeof getDislikes === "function") ? getDislikes() : [];
  if (!dislikes.length || typeof matchesDislike !== "function") return dishes;
  var quedan = dishes.filter(function (dish) {
    if (dish.items && dish.items.some(function (item) { return matchesDislike(item.name, dislikes); })) return false;
    return !matchesDislike(dish.name, dislikes);
  });
  return quedan.length ? quedan : dishes;
}

/**
 * Coste mínimo REALISTA de una categoría: el plato más barato, a ración
 * normal (0.70×–MAX_PORTION_SCALE, sin recurrir a la simplificación de emergencia).
 * Se usa para reservar presupuesto para las tomas siguientes del día
 * (lookahead), no como suelo absoluto de viabilidad.
 *
 * @param {string} category
 * @param {string} storeId
 * @param {object} target
 * @returns {number}
 */
function estimateMinMealCost(category, storeId, target) {
  var wholeCategory = DISH_DB.filter(function (d) { return d.category === category; });
  if (wholeCategory.length === 0) return 0;
  var costs = wholeCategory.map(function (d) { return estimateScaledCost(d, target, storeId).cost; });
  return Math.min.apply(null, costs);
}

/**
 * Coste mínimo ABSOLUTO de una categoría: el plato más barato, reducido
 * hasta MIN_PORTION_SCALE. Es el suelo real usado solo para el mensaje
 * final de inviabilidad — "ni siquiera así alcanza" — no para reservar
 * presupuesto durante la asignación normal (sería demasiado pesimista).
 *
 * @param {string} category
 * @param {string} storeId
 * @returns {number}
 */
function estimateAbsoluteMinMealCost(category, storeId) {
  var wholeCategory = DISH_DB.filter(function (d) { return d.category === category; });
  if (wholeCategory.length === 0) return 0;
  var costs = wholeCategory.map(function (d) {
    // Redondeo hacia ARRIBA a propósito (nunca hacia el más cercano): la
    // reserva que se calcula a partir de este valor nunca debe prometer
    // más margen del que en realidad existe, o el céntimo perdido por
    // redondeo se acumula y termina dejando sin presupuesto a una toma
    // posterior (visto y corregido durante las pruebas).
    return Math.ceil(priceDishAtStore(d, storeId).cost * MIN_PORTION_SCALE * 100) / 100;
  });
  return Math.min.apply(null, costs);
}

// ── Coste de compra MARGINAL a la escala de ración de una toma ────────────

/**
 * Escala + coste de compra MARGINAL de un plato al objetivo calórico de la
 * toma — el equivalente a estimateScaledCost() pero con el número que
 * ahora SÍ decide el presupuesto (ver cabecera del archivo). El factor de
 * escala sigue viniendo del objetivo calórico (decisión nutricional, ajena
 * al precio); el coste se evalúa DESPUÉS, a esa escala, vía
 * js/core/budget.js (estimateDishMarginalPurchaseCost) — nunca se
 * reimplementa aquí la lógica de paquetes/despensa.
 *
 * @param {object} dish
 * @param {object} target        - { kcal, ... } objetivo de la toma
 * @param {string} storeId
 * @param {object} committedGrams - gramos ya comprometidos hoy por tomas anteriores
 * @param {object|null} pantryState
 * @param {number} [factorTope] - factorDeTopes del día (2026-11-06): el coste se
 *   estima a la escala a la que de verdad se va a servir (escalaConTopes); sin
 *   esto, un plato con tope se tasaba más caro de lo que es
 * @returns {{ scaleFactor:number, marginalCost:number }}
 */
function estimateScaledPurchaseImpact(dish, target, storeId, committedGrams, pantryState, factorTope) {
  var rawScale = target.kcal / Math.max(dish.kcal, 1);
  var scaleFactor = escalaConTopes(dish, Math.min(MAX_PORTION_SCALE, Math.max(0.70, rawScale)), factorTope);
  var marginalCost = estimateDishMarginalPurchaseCost(dish, scaleFactor, committedGrams, storeId, pantryState);
  return { scaleFactor: scaleFactor, marginalCost: marginalCost };
}

/**
 * Reserva conservadora de presupuesto de COMPRA para el lookahead de tomas
 * siguientes (plan-generator.js) — sustituye a estimateAbsoluteMinMealCost
 * (usageCost) en ese punto de uso. Deliberadamente IGNORA despensa y
 * comprometidos (`pantryState: null`, `committedGrams: {}` frescos): cada
 * categoría se evalúa en solitario, como si nada más del día ya la
 * cubriera, para nunca prometer más margen del que en realidad existe (si
 * fuera consciente de despensa/comprometidos, dos categorías podrían
 * "reclamar" el mismo paquete ya comprado o la misma despensa dos veces,
 * infra-reservando). El margen real que la despensa/reuso de paquetes
 * pueda aportar se refleja de todas formas en el coste marginal REAL que
 * paga cada toma al elegirse (estimateScaledPurchaseImpact) — esta
 * reserva es solo el techo conservador que evita que una toma temprana se
 * quede sin presupuesto real para las siguientes.
 *
 * @param {string} category
 * @param {string} storeId
 * @returns {number}
 */
function estimateAbsoluteMinPurchaseCost(category, storeId) {
  var wholeCategory = DISH_DB.filter(function (d) { return d.category === category; });
  if (wholeCategory.length === 0) return 0;
  var costs = wholeCategory.map(function (d) {
    return estimateDishMarginalPurchaseCost(d, MIN_PORTION_SCALE, {}, storeId, null);
  });
  return Math.min.apply(null, costs);
}

// ── Puntuación de diversidad (sin cambios respecto a la versión anterior) ──

/**
 * Calcula la puntuación de diversidad de un plato dado el estado de uso.
 * Solo actúa como desempate dentro de platos de eficiencia proteína/precio
 * similar — ver scoreDishForSelection().
 *
 * @param {object}   dish
 * @param {object}   usedState  - { usedNames[], usedProts[], usedTastes[] }
 * @returns {number}
 */
function diversityScore(dish, usedState) {
  let score = Math.random();                          // tiebreak aleatorio

  const protCount = usedState.usedProts.filter(function (p) {
    return p === dish.mainProt;
  }).length;

  if (protCount === 0)            score += 5;         // primera vez este mainProt
  else                            score -= protCount * 3; // penaliza repetición

  if (usedState.usedNames.indexOf(dish.name) === -1) score += 3;  // plato nuevo
  else                                               score -= 10; // ya aparece hoy

  const tasteCount = usedState.usedTastes.filter(function (t) {
    return t === dish.taste;
  }).length;
  if (tasteCount === 0) score += 1;                  // sabor no visto aún

  return score;
}

// ── Lo principal de cada toma: distinto en el día y de la misma toma de ayer (2026-11-06) ──
// Queja del dueño: «каждый день я ем по сути одно и то же утром днём и
// вечером, на следующий день также». El plato ya no se repetía (usedNames
// hoy, avoidDishNames entre días), pero lo de dentro sí: medido en 108 días
// de planes de 3 días, en el 28% comida y cena llevaban la misma proteína
// («Lentejas con verduras y arroz» y de cena «Crema de lentejas»). El envase
// abierto a mediodía salía casi gratis por la noche (committedGrams) y los 3
// puntos de diversityScore no pesaban nada frente al coste.
//
// «Lo principal» de un plato es su fuente de proteína (mainProt, con las
// legumbres juntas), cada ingrediente que aporta al menos el 30% de su
// proteína («Lentejas estofadas con muslos de pollo» es pollo Y lentejas) y
// su base: el arroz, la pasta, la patata... que trae al menos el 40% de sus
// hidratos. Con solo la proteína salían «Sardinas con pasta y verduras» de
// comida y «Garbanzos con pasta y verduras» de cena: distinto en la ficha, lo
// mismo en el plato. El pan no cuenta: tostada por la mañana y bocadillo por
// la noche es normal.
// pickDish() lo aplica como FILTRO sobre lo que ya cabe en el presupuesto,
// igual que avoidDishNames: nunca cuesta dinero de más ni deja la toma vacía.
var PRINCIPAL_PARTE_PROTEINA = 0.3;
var PRINCIPAL_PARTE_HIDRATOS = 0.4;
var BASE_DE_HIDRATOS = /arroz|pasta|patata|batata|quinoa|cusc|avena|granola|copos de|tortillas de trigo/i;
var _principalesPorPlato = {};
var _platoPorNombre = null;

/** La clave de una base: el arroz blanco y el integral son el mismo arroz. */
function _claveDeBase(nombre) {
  return (/arroz/i.test(nombre) && !/tortitas/i.test(nombre)) ? "b:arroz" : "b:" + nombre;
}

/** La familia de una fuente de proteína: las legumbres, juntas. */
function _familiaDeProteina(mainProt) {
  if (typeof mainProt !== "string" || !mainProt || mainProt === "none") return null;
  return (mainProt === "lentejas" || mainProt === "garbanzos") ? "legumbre" : mainProt;
}

/**
 * Las claves de lo principal de un plato ("p:pollo", "i:Lentejas cocidas",
 * "b:arroz").
 * @param {object} dish
 * @returns {string[]}
 */
function principalesDelPlato(dish) {
  if (!dish || typeof dish.name !== "string") return [];
  var ya = _principalesPorPlato[dish.name];
  if (ya) return ya;
  var claves = [];
  var familia = _familiaDeProteina(dish.mainProt);
  if (familia) claves.push("p:" + familia);
  var items = dish.items || [];
  if (items.length && typeof computeDishIngredientNutrition === "function") {
    var nut = computeDishIngredientNutrition(dish, 1);
    var prot = 0, hid = 0;
    nut.forEach(function (n) { prot += (n && n.protein) || 0; hid += (n && n.carbs) || 0; });
    items.forEach(function (it, i) {
      if (/^pan\b/i.test(it.name)) return;
      if (0 < prot && PRINCIPAL_PARTE_PROTEINA <= ((nut[i] && nut[i].protein) || 0) / prot) claves.push("i:" + it.name);
      if (0 < hid && PRINCIPAL_PARTE_HIDRATOS <= ((nut[i] && nut[i].carbs) || 0) / hid && BASE_DE_HIDRATOS.test(it.name)) {
        var base = _claveDeBase(it.name);
        if (claves.indexOf(base) === -1) claves.push(base);
      }
    });
  }
  _principalesPorPlato[dish.name] = claves;
  return claves;
}

/** El plato de DISH_DB con ese nombre, o null. */
function _platoDeNombre(nombre) {
  if (!_platoPorNombre) {
    _platoPorNombre = {};
    DISH_DB.forEach(function (d) { _platoPorNombre[d.name] = d; });
  }
  return _platoPorNombre[nombre] || null;
}

/**
 * Lo principal de unos platos, juntos: { clave: true }.
 * @param {string[]} nombres
 * @returns {Object}
 */
function principalesDeLosPlatos(nombres) {
  var out = {};
  (nombres || []).forEach(function (n) {
    principalesDelPlato(_platoDeNombre(n)).forEach(function (k) { out[k] = true; });
  });
  return out;
}

/**
 * ¿Lleva el plato algo de lo principal de `usados`? Con `parte`, solo de esa
 * parte: "proteina" (claves p: e i:) o "base" (b:).
 */
function _compartePrincipal(dish, usados, parte) {
  if (!usados) return false;
  return principalesDelPlato(dish).some(function (k) {
    if (parte === "base" && k.indexOf("b:") !== 0) return false;
    if (parte === "proteina" && k.indexOf("b:") === 0) return false;
    return usados[k] === true;
  });
}

/**
 * Los platos de una lista que cumplen una preferencia, o la lista entera si
 * ninguno la cumple: una preferencia nunca deja una toma sin plato.
 */
function _preferirLosQue(lista, vale) {
  var buenos = lista.filter(vale);
  return buenos.length ? buenos : lista;
}

// La variedad no puede dejar la toma corta de proteína. Medido sin este freno
// (162 días): con 10 € y un objetivo de definición, la proteína del día bajó
// de una mediana del 96% al 82% -- lo único asequible que no repetía era pasta
// con salchichas. Se exige que lo que no repite dé al menos este tanto de la
// proteína del mejor plato de la lista (o del objetivo de la toma, si es menor).
//
// Las kcal NO llevan un freno igual, y se probó: con uno del 85% los días bajo
// el 90% de las kcal bajaban de 26 a 15, pero los de grasa por encima del 150%
// subían de 30 a 45 (lo que más calorías trae suele ser lo más graso) y comida
// y cena volvían a compartir lo principal en 27 días de 162; con uno del 70%,
// 18, 38 y 12. Lo que falta de kcal lo ponen los acompañamientos
// (anadirGuarniciones en plan-generator.js), que es lo que eligió el dueño.
var VARIEDAD_PROTEINA_MIN = 0.85;

/**
 * Como _preferirLosQue, pero solo con lo que cumple la preferencia y trae casi
 * tanta proteína como lo mejor de la lista (VARIEDAD_PROTEINA_MIN). Si nada
 * de eso queda, la lista entera: se repite.
 * @param {object[]} lista
 * @param {function(object):boolean} vale
 * @param {function(object):number} [protDe] - proteína del plato a la escala que se serviría
 * @param {number} [objetivoProt] - proteína objetivo de la toma
 */
function _preferirSinPerderProteina(lista, vale, protDe, objetivoProt) {
  var buenos = lista.filter(vale);
  if (!buenos.length) return lista;
  if (buenos.length === lista.length || typeof protDe !== "function") return buenos;
  var mejor = 0;
  lista.forEach(function (d) { var p = protDe(d); if (mejor < p) mejor = p; });
  var suelo = VARIEDAD_PROTEINA_MIN * ((0 < objetivoProt) ? Math.min(objetivoProt, mejor) : mejor);
  // Solo los que llegan: si entraran también los flojos, al quitar los que
  // repiten (los más baratos, el envase ya está abierto) ganaría el sorteo lo
  // flojo y barato.
  var llegan = buenos.filter(function (d) { return suelo <= protDe(d); });
  return llegan.length ? llegan : lista;
}

/**
 * Las preferencias de variedad, de más a menos importante, sobre una lista de
 * platos que YA caben en el presupuesto:
 *   1. ningún plato de los días anteriores del plan (data.avoidDishNames): es
 *      la que pidió el dueño primero («точно такой же план на 3 дня»);
 *   2. ni la proteína (2a) ni la base (2b) de otra toma de HOY;
 *   3. ni la proteína (3a) ni la base (3b) de AYER (data.principalesDeAyer,
 *      lo pone generateDietPlanDays; data.tomaKey, attemptPlanAtTier).
 * Cada una se aplica solo si deja algún plato, y de la 2 en adelante solo si
 * lo que queda no pierde proteína (_preferirSinPerderProteina). Proteína y
 * base van por separado: si cambiar de base costara proteína, al menos la
 * proteína sigue sin repetirse.
 * @param {object[]} lista
 * @param {object} data
 * @param {object} usedState
 * @param {function(object):number} [protDe]
 * @param {number} [objetivoProt] - proteína objetivo de la toma
 */
function _conVariedad(lista, data, usedState, protDe, objetivoProt) {
  if (!lista.length) return lista;
  var out = lista;
  var avoid = (data && data.avoidDishNames && data.avoidDishNames.length) ? data.avoidDishNames : null;
  if (avoid) out = _preferirLosQue(out, function (d) { return avoid.indexOf(d.name) === -1; });
  var hoy = (usedState && usedState.usedNames && usedState.usedNames.length)
    ? principalesDeLosPlatos(usedState.usedNames) : null;
  var ayer = (data && data.principalesDeAyer && data.tomaKey) ? data.principalesDeAyer[data.tomaKey] : null;
  [[hoy, "proteina"], [hoy, "base"], [ayer, "proteina"], [ayer, "base"]].forEach(function (paso) {
    if (!paso[0]) return;
    out = _preferirSinPerderProteina(out, function (d) { return !_compartePrincipal(d, paso[0], paso[1]); },
      protDe, objetivoProt);
  });
  return out;
}

/**
 * Indica si el techo de la toma deja poco margen respecto a la cuota
 * orientativa o al coste mínimo viable del pool.
 *
 * @param {number} maxCost
 * @param {number} targetSpend  - cuota orientativa (€) de la toma
 * @param {number} minReferenceCost - coste mínimo de referencia del pool
 * @returns {boolean}
 */
function isBudgetTight(maxCost, targetSpend, minReferenceCost) {
  var reference = Math.max(minReferenceCost, targetSpend * 0.9, 0.01);
  return maxCost / reference < BUDGET_SLACK_TIGHT_THRESHOLD;
}

/**
 * Ajuste del plato escalado a los macros objetivo de la toma (0–100).
 * @param {object} dish
 * @param {object} target
 * @param {number} scaleFactor
 * @returns {number}
 */
function macroFitScore(dish, target, scaleFactor) {
  var kcal    = dish.kcal    * scaleFactor;
  var protein = dish.protein * scaleFactor;
  var kcalDev = Math.abs(kcal    - target.kcal)    / Math.max(target.kcal,    1);
  var protDev = Math.abs(protein - target.protein) / Math.max(target.protein, 0.01);
  // Hidratos y grasa también cuentan (2026-12-16). Antes solo kcal y
  // proteína, y el plan salía con el reparto que trajeran los platos:
  // volumen a 3.671 kcal con el 72% de sus hidratos; definición de mujer con
  // el 150% de los hidratos y el 65% de la proteína. Pesan menos que la
  // proteína: el reparto de hidratos y grasa admite más holgura.
  var carbDev = (target.carbs > 0 && isFinite(dish.carbs))
    ? Math.abs(dish.carbs * scaleFactor - target.carbs) / target.carbs : 0;
  var fatDev = (target.fat > 0 && isFinite(dish.fat))
    ? Math.abs(dish.fat * scaleFactor - target.fat) / target.fat : 0;
  return Math.max(0, 100 - kcalDev * 35 - protDev * 50 - carbDev * MACRO_FIT_PESO_HIDRATOS - fatDev * MACRO_FIT_PESO_GRASA);
}

/** Peso de los hidratos y de la grasa en macroFitScore (medido con la auditoría de macros, 12 perfiles). */
var MACRO_FIT_PESO_HIDRATOS = 25;
var MACRO_FIT_PESO_GRASA = 10;

/**
 * Premia usar la cuota orientativa cuando hay margen; penaliza elegir
 * opciones muy por debajo de lo asignable (ahorro involuntario).
 *
 * @param {number} estCost
 * @param {number} targetSpend
 * @param {number} maxCost
 * @returns {number}
 */
function allocationScore(estCost, targetSpend, maxCost) {
  var ideal = Math.min(targetSpend, maxCost);
  if (ideal <= 0.01) return 0;
  if (estCost >= ideal * 0.7 && estCost <= maxCost + 0.005) {
    return 5 + 5 * Math.min(1, estCost / ideal);
  }
  if (estCost < ideal * 0.7) {
    return 10 * (estCost / (ideal * 0.7));
  }
  return 0;
}

/**
 * Puntuación unificada para rankear candidatos DENTRO del techo maxCost.
 *
 * La eficiencia de compra es proteína / coste-de-compra-MARGINAL
 * (purchasePpeBucket) — cuánta proteína aporta este plato por cada € que
 * de verdad suma a la compra de hoy, dados los paquetes ya comprometidos y
 * la despensa. proteína/usageCost (usagePpeBucket, vía proteinPerEuro,
 * pricing.js) se conserva como desempate SECUNDARIO de peso menor — sigue
 * siendo información útil (eficiencia de uso del paquete comprado).
 *
 * ── Por qué el modo "tight" ya NO decide solo por proteína/€ (2026-08-19) ──
 * Hasta esta sesión, el modo `tight` puntuaba SOLO por
 * `purchasePpeBucket*100` (+ un desempate casi irrelevante) — sin mirar
 * `macroFit` en absoluto. Legumbres/tofu/tempeh dan sistemáticamente más
 * proteína por € de compra marginal que carne/pescado (paquetes más
 * compartibles entre tomas del mismo día, formatos que casan mejor con el
 * gramaje real que pide un plato — ver auditoría de la sesión), así que
 * ese ×100 en solitario no era un desempate: era casi la ÚNICA variable,
 * y auditado con 1000 generaciones reales dejaba fuera de comida/cena el
 * 89%/72% del catálogo de esas categorías, casi todo carne/pescado, sin
 * importar cuántas veces se regenerara el plan ni lo bien que un plato de
 * carne encajara en macros. Presupuesto ajustado debería significar
 * "prioriza más lo barato de comprar", no "ignora si esto es lo que el
 * usuario pidió comer" — por eso `macroFit` ahora SIEMPRE cuenta, en los
 * dos modos, y `purchasePpeBucket` pasa de ser prácticamente la única
 * variable a ser el criterio más pesado pero no excluyente dentro de
 * `tight` (40 puntos de peso nominal, frente a los 20 de `macroFit` —
 * sigue siendo la variable que más pesa cuando el presupuesto aprieta,
 * que es la intención original del modo, pero ya no aplasta
 * matemáticamente categorías enteras de platos). El modo `allocation`
 * (presupuesto con margen) ya daba peso real a `macroFit`; ahí solo se
 * sube ligeramente el peso de `purchasePpeBucket` (×1 → ×3) para que la
 * eficiencia de compra sea un desempate algo más presente incluso con
 * margen, sin acercarse a dominar sobre macros/asignación de cuota.
 *
 * Modo efficiency (presupuesto ajustado): eficiencia de compra pesa más
 * que en el otro modo, pero el ajuste a los macros objetivo participa
 * siempre — carne/pescado con buen macroFit puede competir de verdad.
 *
 * Modo allocation (margen disponible): macros + uso de cuota (medido en
 * coste de compra marginal) + diversidad siguen mandando; eficiencia de
 * compra/uso como desempate, algo más presente que antes.
 *
 * @param {object} dish
 * @param {object} usedState
 * @param {{ target, maxCost, targetSpend, storeId, committedGrams, pantryState, tight }} ctx
 * @returns {number}
 */
function scoreDishForSelection(dish, usedState, ctx) {
  var div = diversityScore(dish, usedState);
  var impact = estimateScaledPurchaseImpact(dish, ctx.target, ctx.storeId, ctx.committedGrams, ctx.pantryState, ctx.factorTope);
  var purchasePpe = (dish.protein * impact.scaleFactor) / Math.max(impact.marginalCost, 0.01);
  var purchasePpeBucket = Math.round(purchasePpe / 2) * 2;
  var usagePpeBucket = Math.round(proteinPerEuro(dish, ctx.storeId) / 2) * 2; // informativo/desempate, ver arriba
  var macroFit = macroFitScore(dish, ctx.target, impact.scaleFactor);

  // Caducidad (2026-08-25, CORREGIDO 2026-08-26): premia gastar despensa
  // que está a punto de estropearse. Es un EMPUJÓN, nunca una
  // restricción: las restricciones duras (presupuesto, tolerancia de
  // macros) siguen mandando.
  //
  // ── Corrección de una conclusión anterior EQUIVOCADA ─────────────────
  // Aquí había escrito que un término blando NO PUEDE funcionar en este
  // motor, porque `macroFit * 100` da puntuaciones del orden de 10.000 y
  // cualquier peso lo bastante pequeño para ser "un empujón" es demasiado
  // pequeño para mover nada. La MEDICIÓN que lo sostenía era correcta
  // (peso 60 es inerte); la INFERENCIA no. Se generalizó desde un solo
  // peso, y "inerte a 60" no implica "inerte a 2500".
  //
  // Vuelto a medir con despensa DELIBERADAMENTE MIXTA (proteínas, cereales
  // y verduras: una despensa solo de verdura confunde la medida, porque
  // los platos con mucha verdura llevan poca proteína y pierden en
  // macroFit por un motivo que no tiene nada que ver con la caducidad).
  // 80 planes por peso; se compara la urgencia media de los platos
  // ELEGIDOS contra la media del catálogo -- que es la prueba que la
  // conclusión anterior no llegó a pasar:
  //
  //   peso    urgencia elegidos vs catálogo    error kcal   violaciones
  //     60          -2,6 SE  (inerte)             3,2%           0
  //   1000          -0,5 SE  (empate)             3,1%           0
  //   2500          +4,2 SE  (funciona)           3,2%           1
  //   5000          +9,2 SE                       2,3%           1
  //   9000         +17,4 SE                       2,3%           2
  //
  // El error de kcal NO se mueve en todo el rango, y las violaciones
  // tampoco. El motivo que se daba para no subir el peso -- "competiría
  // con el ajuste de macros" -- resultó ser falso.
  //
  // 2500 es la elección conservadora: el efecto ya es claro y el término
  // sigue siendo un empujón. Con una urgencia típica de ~0,2 aporta unos
  // 500 puntos, bastante por debajo del sesgo de cocina (1500).
  //
  // Necesita MÁS peso que el sesgo de cocina y no es incoherente: la
  // urgencia es un valor continuo de 0 a 1 que casi siempre ronda 0,2,
  // mientras que la cocina es un 1500 plano cuando acierta.
  //
  // LO CADUCADO SIGUE VALIENDO 0 A CUALQUIER PESO: EXPIRY_TIER_WEIGHT
  // (expiry.js) da `caducado: 0`, así que el término entero es 0 y ningún
  // peso puede empujar a nadie hacia comida en mal estado. Hay un test.
  //
  // `expiry.js` es opcional como el resto de módulos no críticos: si no
  // está cargado el término vale 0 y el motor puntúa exactamente como
  // antes -- de ahí que los golden-master no se muevan.
  var expiry = (typeof dishExpiryUrgency === "function" && ctx.pantryState)
    ? dishExpiryUrgency(dish.items, ctx.pantryState, ctx.todayISO)
    : 0;

  // Sesgo de cocina (2026-08-26). SESGO, no filtro: quien prefiere comida
  // española sigue viendo pasta, solo la ve menos. Sin preferencia, o con
  // un plato `neutra`, vale 0 exacto y el motor puntúa como antes -- por
  // eso los golden-master no se mueven.
  //
  // En la rama `tight` va a un cuarto de peso: cuando el presupuesto
  // aprieta, la puntuación entera se mueve en una escala cinco veces menor
  // (macroFit x20 en vez de x100), así que el mismo número sería aquí
  // cinco veces más fuerte y dejaría de ser un sesgo.
  var cuisineBias = 0;
  if (typeof getDishCuisine === "function" && ctx.cuisinePref && ctx.cuisinePref !== "mixta") {
    if (getDishCuisine(dish.name) === ctx.cuisinePref) cuisineBias = CUISINE_BIAS_WEIGHT;
  }

  // ── Eje "qué busco al comer" (2026-09-01) ──────────────────────────
  //   satiety  comida por euro: se premia el plato que más CALORÍAS aporta
  //            por euro de compra marginal.
  //   protein  se refuerza el término de proteína por euro que ya existía.
  //   balanced no toca nada (los golden-master no se mueven).
  //
  // Los pesos (5 y 250) se barrieron a mano contra planes reales. El margen
  // aquí es MUCHO menor que en el modo sin cocinar, y la razón es de fondo:
  // allí se eligen productos sueltos, aquí platos ya compuestos que además
  // tienen que cuadrar macros, así que `macroFit * 100` domina y solo deja
  // mover el desempate. Medido a 16 € y 2.800 kcal: proteína 200 g frente a
  // 184 g en equilibrado, y saciante ~0,3 € más barato. Subir más los pesos
  // no mejoraba (a x10 el orden se volvía errático); si se quiere separar
  // más los modos, el camino es el catálogo, no el peso.
  var pri = ctx.eatingPriority || "balanced";
  var kcalPerEuro = (dish.kcal * impact.scaleFactor) / Math.max(impact.marginalCost, 0.01);
  var satietyBonus = (pri === "satiety") ? Math.min(kcalPerEuro, 2000) : 0;
  var proteinBoost = (pri === "protein") ? purchasePpeBucket * 250 : 0;

  if (ctx.tight) {
    // RESULTADO NULO, anotado para que nadie lo vuelva a intentar
    // (2026-09-02): se probó añadir aquí un premio explícito por kcal/€
    // MARGINAL, con la idea de que "aprovecha el paquete que ya has
    // abierto" redujera el sobrante. No mueve nada. Barrido de pesos
    // 0/5/20/60 a 8 €, 50 planes cada uno: sobrante 30/34/32/31%, uso del
    // envase 62/57/63/62% -- ruido, sin tendencia.
    //
    // El motivo es que el incentivo YA está saturado: `purchasePpeBucket`
    // es proteína / coste marginal, y el coste marginal de seguir tirando
    // de un envase abierto tiende a 0, así que ese término (x40) se dispara
    // solo. Añadir kcal/€ encima no cambia el orden de nada.
    //
    // El sobrante que queda NO es de puntuación, es de tamaño de envase:
    // un día no puede comerse un kilo de arroz. Medido, el mismo perfil a
    // 8 €/día: a 1 día sobra el 33% y sale a 8,03 €/día; a 7 días sobra el
    // 22% y sale a 6,95 €/día. La respuesta a "compré por 5 y comí por 5"
    // es planificar varios días, no puntuar distinto.
    return macroFit * 20 + purchasePpeBucket * 40 + usagePpeBucket * 0.5 + div
      + expiry * 15 + cuisineBias * 0.25 + satietyBonus * 5 + proteinBoost;
  }

  var allocation = allocationScore(impact.marginalCost, ctx.targetSpend, ctx.maxCost);
  // En modo saciante la asignación pesa MENOS: `allocationScore` premia
  // gastar la cuota entera ("ahorro involuntario" se penaliza), que es justo
  // lo contrario de lo que pide quien solo quiere llenarse barato.
  var allocationWeight = (pri === "satiety") ? 8 : 30;
  return macroFit * 100 + allocation * allocationWeight + div * 10 + purchasePpeBucket * 3
    + usagePpeBucket * 0.5 + expiry * EXPIRY_BIAS_WEIGHT + cuisineBias
    + satietyBonus * 5 + proteinBoost;
}

/**
 * Ordena candidatos por scoreDishForSelection (mayor primero), conservando
 * la puntuación de cada uno — la necesita pickWeightedByScore() para saber
 * qué tan CERCA está cada candidato del mejor, no solo su posición.
 *
 * @param {object[]} dishes
 * @param {object} usedState
 * @param {object} ctx
 * @returns {{dish:object, score:number}[]}
 */
function rankDishesByBudgetMode(dishes, usedState, ctx) {
  return dishes
    .map(function (d) { return { dish: d, score: scoreDishForSelection(d, usedState, ctx) }; })
    .sort(function (a, b) { return b.score - a.score; });
}

/**
 * Cuánto "reparte" la lotería entre candidatos de score parecido, como
 * fracción del score máximo del grupo. Con macroFit/ppeBucket pesando ×100,
 * varios platos a solo un 1-5% de diferencia relativa son, en la práctica,
 * igual de buenos — deberían tener probabilidades parecidas de salir, en
 * vez de que el primero gane siempre solo por estar en el puesto #1.
 * Subir este valor reparte más (más variedad, menos fiel al ranking);
 * bajarlo concentra más en el primer puesto.
 *
 * ── Sin tope de candidatos (2026-08-19) ──────────────────────────────────
 * Hasta esta sesión, `pickWeightedByScore`/`pickWeightedFromTop` recortaban
 * `ranked` a los 12 mejores (`TOP_CANDIDATES_POOL`) antes de sortear —
 * cualquier candidato fuera del top-12 tenía 0% de probabilidad SIEMPRE,
 * sin importar cuántas veces se regenerara el plan. Auditoría con 1000
 * generaciones reales (perfil fijo, ver conversación de la sesión) lo
 * confirmó de forma medible: desayuno y comida — las dos categorías cuyo
 * score es casi determinista porque se resuelven con `usedState`/
 * `committedGrams` todavía vacíos — solo mostraron 12 platos distintos
 * cada una en 1000 intentos, exactamente el tope, de un catálogo de 64 y
 * 110 respectivamente. El recorte a 12 no aportaba nada que la propia
 * lotería softmax no hiciera ya sola (un candidato muy por debajo del
 * máximo recibe peso ~0 de todas formas, ver la fórmula de `temperature`
 * más abajo) — solo excluía candidatos con una probabilidad YA pequeña
 * pero real, convirtiéndola en cero. Ahora la lotería considera TODO
 * `ranked` — el peso exponencial (softmax) sigue haciendo que solo los
 * candidatos cerca del máximo tengan una probabilidad práctica de salir,
 * pero ninguno queda estructuralmente a cero solo por su posición.
 */
var SELECTION_TEMPERATURE_RATIO = 0.15;

/**
 * Elige un plato entre los candidatos de `ranked` (con score) mediante una
 * lotería ponderada por lo CERCA que está cada score del máximo (softmax),
 * no por su posición fija en el ranking ni por un recorte previo del pool
 * (ver nota "Sin tope de candidatos" junto a SELECTION_TEMPERATURE_RATIO).
 *
 * Por qué softmax y no pesos fijos por posición: con pesos fijos (ej.
 * 3/2/1), el candidato #1 se llevaba siempre la misma probabilidad aunque
 * estuviera empatado por debajo del 1% con el #2 y el #3 — que es justo lo
 * que pasaba con "comida": el mejor plato quedaba a menos de un 1% del
 * segundo, pero aun así ganaba la lotería la mitad de las veces,
 * sintiéndose repetitivo. Al ponderar por la distancia real de score
 * (relativa a la magnitud del mejor), candidatos casi empatados obtienen
 * probabilidades casi iguales, y solo un candidato CLARAMENTE mejor domina
 * la lotería — un candidato muy por debajo del máximo recibe un peso
 * exponencialmente pequeño (nunca cero mientras `ranked` no esté vacío),
 * así que no hace falta un recorte manual del pool para lograr lo mismo.
 *
 * @param {{dish:object, score:number}[]} ranked - ya ordenado, mejor primero
 * @returns {object} - el dish elegido
 */
function pickWeightedByScore(ranked) {
  if (ranked.length <= 1) return ranked[0].dish;

  var maxScore = ranked[0].score;
  var temperature = Math.max(Math.abs(maxScore) * SELECTION_TEMPERATURE_RATIO, 0.01);

  var weights = ranked.map(function (entry) {
    return Math.exp((entry.score - maxScore) / temperature); // 1 para el mejor, ~0 para los muy alejados
  });
  var totalWeight = weights.reduce(function (a, b) { return a + b; }, 0);

  var r = Math.random() * totalWeight;
  for (var i = 0; i < ranked.length; i++) {
    r -= weights[i];
    if (r <= 0) return ranked[i].dish;
  }
  return ranked[0].dish;
}

/**
 * Variante de la lotería ponderada para cuando solo se tiene un array de
 * platos ya ordenados por prioridad (sin score numérico) — ej. el fallback
 * de fase 2 en modo "tight", ordenado por coste nativo ascendente. Usa peso
 * lineal decreciente por posición en vez de distancia real de score — sin
 * recorte previo del pool, mismo razonamiento que pickWeightedByScore (ver
 * nota "Sin tope de candidatos" junto a SELECTION_TEMPERATURE_RATIO): un
 * candidato en la última posición de una lista larga recibe un peso lineal
 * pequeño pero real, nunca cero solo por estar "demasiado abajo".
 *
 * @param {object[]} ranked - candidatos ya ordenados, mejor/más prioritario primero
 * @returns {object}
 */
function pickWeightedFromTop(ranked) {
  if (ranked.length <= 1) return ranked[0];

  var totalWeight = 0;
  var weights = [];
  for (var i = 0; i < ranked.length; i++) {
    var w = ranked.length - i; // más peso a los mejor puntuados
    weights.push(w);
    totalWeight += w;
  }

  var r = Math.random() * totalWeight;
  for (var j = 0; j < ranked.length; j++) {
    r -= weights[j];
    if (r <= 0) return ranked[j];
  }
  return ranked[0];
}

// ── Selección principal (cascada de presupuesto) ────────────────────────────

/**
 * Elige el mejor plato para una toma respetando el presupuesto de forma
 * ESTRICTA — nunca lo supera intencionadamente. Ver cascada descrita en
 * la cabecera del archivo. Actualiza usedState in-place solo cuando
 * efectivamente elige un plato.
 *
 * @param {string} category
 * @param {object} data        - { cookTime, taste }
 * @param {object} usedState   - { usedNames[], usedProts[], usedTastes[] }
 * @param {number} tier        - índice en RELAXATION_TIERS
 * @param {number} maxCost     - tope DURO en € para esta toma (calculado
 *                                dinámicamente por plan-generator.js con
 *                                reserva para las tomas siguientes)
 * @param {object} target      - { kcal, protein, carbs, fat } objetivo
 * @param {string} storeId
 * @param {number} [targetSpend] - cuota orientativa de la toma (presupuesto
 *                                diario × ratio calórico); por defecto maxCost
 * @param {object} committedGrams - gramos ya comprometidos hoy por tomas
 *                                anteriores de este mismo intento (ver
 *                                cabecera del archivo) — MUTADO por
 *                                plan-generator.js después de cada elección,
 *                                nunca aquí dentro
 * @param {object|null} pantryState - snapshot de getPantryState(), o null
 * @returns {{
 *   dish: object|null,
 *   scaleFactor: number,
 *   simplified: boolean,
 *   reason: null|"no_dishes_in_category"|"budget_infeasible",
 *   minPossibleCost: number|null
 * }}
 */
function pickDish(category, data, usedState, tier, maxCost, target, storeId, targetSpend, committedGrams, pantryState) {
  var relax = resolveTier(tier);
  // Los platos "de dejar hecho la noche antes" (overnight oats) solo se
  // permiten a partir del DÍA 2 de un plan de varios días: la víspera del
  // día 1 el usuario todavía no tenía el plan. Sin planDays (>1) y sin
  // dayIndex (>0) explícitos -> no se permiten.
  var allowMakeAhead = (data && data.planDays > 1 && data.dayIndex > 0) === true;
  var pool = filterDishesByTimeTaste(category, data.cookTime, data.taste, relax, allowMakeAhead);

  // No repetir un plato que YA sale hoy. Esto era solo una penalización de
  // puntuación (-10 en diversityScore), y una penalización se puede
  // perder: en la rama `tight` la diversidad pesa 1, así que 13 puntos no
  // sobreviven a un macroFit x100. Resultado medido: el 14% de los planes
  // repetía un plato dentro del mismo día, y casi siempre era el snack
  // (snack y snack2 comparten categoría, así que compiten por los mismos
  // platos). Con 7 días en pantalla a la vez, eso se ve enseguida.
  //
  // Se hace como FILTRO y no como peso porque es una regla, no una
  // preferencia. Y se cae al pool completo si al quitarlos no queda nada:
  // antes repetir que dejar la toma vacía.
  if (usedState && usedState.usedNames && usedState.usedNames.length) {
    var fresh = pool.filter(function (d) {
      return usedState.usedNames.indexOf(d.name) === -1;
    });
    if (fresh.length) pool = fresh;
  }
  var spendTarget = (typeof targetSpend === "number" && isFinite(targetSpend) && targetSpend > 0)
    ? targetSpend
    : maxCost;

  // Proteína de un plato a la escala que se serviría, para que la variedad
  // no deje la toma corta (_conVariedad). Un cálculo por plato y llamada.
  var _impactos = {};
  function protDe(d) {
    var imp = _impactos[d.name];
    if (!imp) imp = _impactos[d.name] = estimateScaledPurchaseImpact(d, target, storeId, committedGrams, pantryState, data && data.factorTope);
    return (d.protein || 0) * ((imp && imp.scaleFactor) || 1);
  }

  // Fase 1: candidatos que ya cumplen tiempo/sabor del tier Y caben en
  // maxCost por coste de compra MARGINAL (ver cabecera del archivo) — NO
  // usageCost.
  var affordable = pool.filter(function (dish) {
    return estimateScaledPurchaseImpact(dish, target, storeId, committedGrams, pantryState, data && data.factorTope).marginalCost <= maxCost + 0.005;
  });

  // Se lee UNA vez por selección, no por plato: getCuisinePreference()
  // toca localStorage a través de getSettings(), y puntuamos cientos de
  // candidatos por toma.
  var cuisinePref = (typeof getCuisinePreference === "function") ? getCuisinePreference() : "mixta";
  var eatingPriority = (typeof getEatingPriority === "function") ? getEatingPriority() : "balanced";

  // Variedad (_conVariedad): lo principal distinto del de las otras tomas de
  // hoy, ningún plato de los días anteriores del MISMO plan
  // (data.avoidDishNames, lo rellena generateDietPlanDays) y lo principal
  // distinto del de esta toma ayer. Es un filtro sobre lo que YA cabe en el
  // presupuesto, no sobre el pool entero: la variedad no puede costar dinero
  // ni empujar una toma por encima de su tope. Si TODO lo asequible se repite,
  // se repite -- antes repetir que romper el presupuesto o dejar la toma
  // vacía. Ver la cabecera de generateDietPlanDays().
  affordable = _conVariedad(affordable, data, usedState, protDe, target && target.protein);

  if (affordable.length > 0) {
    var minPoolCost = Math.min.apply(null, affordable.map(function (d) {
      return estimateScaledPurchaseImpact(d, target, storeId, committedGrams, pantryState, data && data.factorTope).marginalCost;
    }));
    var scoreCtx = {
      factorTope: data && data.factorTope,
      target: target,
      maxCost: maxCost,
      targetSpend: spendTarget,
      storeId: storeId,
      committedGrams: committedGrams,
      pantryState: pantryState,
      // Día del plan, no "hoy": lo pone plan-generator.js a partir de
      // dayIndex. Sin él, el día 5 heredaba las prisas del día 1.
      todayISO: data && data.planISO,
      tight: isBudgetTight(maxCost, spendTarget, minPoolCost),
      cuisinePref: cuisinePref,
      eatingPriority: eatingPriority
    };
    var ranked = rankDishesByBudgetMode(affordable, usedState, scoreCtx);
    return finalizePick(pickWeightedByScore(ranked), target, storeId, usedState, false, null);
  }

  // Fase 2: nada en el pool filtrado cabe → buscar en TODA la categoría
  // (ignora tiempo/sabor, nunca el presupuesto). Los "no me gusta" se
  // siguen respetando aquí: antes también se ignoraban, y con el
  // presupuesto justo «No me gusta» del plan volvía a traer el producto
  // que se acababa de quitar (medido: yogur griego, 1 de 4 tomas). Solo si
  // no queda NINGÚN plato de la categoría se cae a la categoría entera.
  var wholeCategory = _sinPlatosNoGustados(DISH_DB.filter(function (d) { return d.category === category; }));
  if (wholeCategory.length === 0) {
    return { dish: null, scaleFactor: 1, simplified: false, reason: "no_dishes_in_category", minPossibleCost: null };
  }

  var priced = wholeCategory
    .map(function (d) {
      var impact = estimateScaledPurchaseImpact(d, target, storeId, committedGrams, pantryState, data && data.factorTope);
      return { dish: d, purchaseImpact: impact.marginalCost, est: impact };
    })
    .sort(function (a, b) { return a.purchaseImpact - b.purchaseImpact; }); // coste de compra marginal — base para fases 3–4

  var fitting = priced.filter(function (p) { return p.purchaseImpact <= maxCost + 0.005; });
  if (fitting.length > 0) {
    var minFitCost = fitting[0].purchaseImpact;
    var fallbackCtx = {
      factorTope: data && data.factorTope,
      target: target,
      maxCost: maxCost,
      targetSpend: spendTarget,
      storeId: storeId,
      committedGrams: committedGrams,
      pantryState: pantryState,
      // Día del plan, no "hoy": lo pone plan-generator.js a partir de
      // dayIndex. Sin él, el día 5 heredaba las prisas del día 1.
      todayISO: data && data.planISO,
      tight: isBudgetTight(maxCost, spendTarget, minFitCost),
      cuisinePref: cuisinePref,
      eatingPriority: eatingPriority
    };
    // Ya viene ordenado por coste de compra marginal asc.; filtrar no lo desordena.
    var fittingDishes = _conVariedad(fitting.map(function (p) { return p.dish; }), data, usedState, protDe, target && target.protein);
    var chosenDish = fallbackCtx.tight
      ? pickWeightedFromTop(fittingDishes)
      : pickWeightedByScore(rankDishesByBudgetMode(fittingDishes, usedState, fallbackCtx));
    return finalizePick(chosenDish, target, storeId, usedState, false, null);
  }

  var cheapest = priced[0];

  // Fase 3: ni el más barato de compra cabe a ración normal → reducir la
  // ración (simplificar el menú) hasta MIN_PORTION_SCALE para intentar que
  // el coste de compra marginal quepa
  var shrunk = shrinkToFitPurchaseBudget(cheapest.dish, storeId, maxCost, committedGrams, pantryState);
  if (shrunk !== null) {
    return finalizePick(cheapest.dish, target, storeId, usedState, true, shrunk);
  }

  // Fase 4: ni reduciendo al mínimo razonable cabe → irresoluble a este tope
  return {
    dish: null, scaleFactor: 1, simplified: false,
    reason: "budget_infeasible",
    minPossibleCost: cheapest.dish
      ? round2(estimateDishMarginalPurchaseCost(cheapest.dish, MIN_PORTION_SCALE, committedGrams, storeId, pantryState))
      : 0
  };
}

/**
 * Calcula el factor de escala necesario para que el coste de compra
 * MARGINAL de un plato quepa en maxCost, sin bajar de MIN_PORTION_SCALE.
 * Nunca sube del máximo habitual (MAX_PORTION_SCALE) — solo se usa para
 * ENCOGER. A diferencia de la versión anterior (usageCost, lineal con la
 * escala, solución analítica directa), el coste de compra NO es lineal con
 * la escala (función escalón por el redondeo a paquetes) — no hay fórmula
 * cerrada, así que se busca por bisección: el coste de compra marginal es
 * monótono no-decreciente al subir la escala (más gramos requeridos nunca
 * necesita MENOS paquetes, con `committedGrams`/`pantryState` fijos), así
 * que la bisección converge de forma fiable.
 *
 * @param {object} dish
 * @param {string} storeId
 * @param {number} maxCost
 * @param {object} committedGrams
 * @param {object|null} pantryState
 * @returns {number|null} - factor de escala, o null si ni al mínimo cabe
 */
function shrinkToFitPurchaseBudget(dish, storeId, maxCost, committedGrams, pantryState) {
  function costAt(scale) {
    return estimateDishMarginalPurchaseCost(dish, scale, committedGrams, storeId, pantryState);
  }

  if (costAt(MIN_PORTION_SCALE) > maxCost + 0.005) return null; // ni al mínimo cabe

  var lo = MIN_PORTION_SCALE, hi = MAX_PORTION_SCALE;
  for (var i = 0; i < 24; i++) { // 24 iteraciones: precisión sobrada para 2 decimales de €
    var mid = (lo + hi) / 2;
    if (costAt(mid) <= maxCost + 0.005) lo = mid; else hi = mid;
  }
  return round2(lo);
}

/**
 * Registra el plato elegido en usedState (diversidad) y devuelve el
 * resultado en la forma que espera plan-generator.js.
 *
 * @param {object} dish
 * @param {object} target
 * @param {string} storeId
 * @param {object} usedState
 * @param {boolean} simplified
 * @param {number|null} forcedScaleFactor - si viene de shrinkToFitBudget
 * @returns {object}
 */
function finalizePick(dish, target, storeId, usedState, simplified, forcedScaleFactor) {
  usedState.usedNames.push(dish.name);
  usedState.usedProts.push(dish.mainProt);
  usedState.usedTastes.push(dish.taste);

  var scaleFactor = (typeof forcedScaleFactor === "number")
    ? forcedScaleFactor
    : Math.min(MAX_PORTION_SCALE, Math.max(0.70, target.kcal / Math.max(dish.kcal, 1)));

  return { dish: dish, scaleFactor: scaleFactor, simplified: !!simplified, reason: null, minPossibleCost: null };
}

// ── Plato de última instancia (error de datos, no de presupuesto) ─────────

/**
 * Construye un plato vacío y seguro para una categoría sin ningún dato
 * disponible en DISH_DB. Esto es un problema de datos/configuración, no de
 * restricciones del usuario, y nunca debería ocurrir con el dataset actual
 * (204 platos, todas las categorías cubiertas) — pero garantiza que el
 * generador jamás falle si eso cambiara.
 *
 * @param {string} category
 * @returns {object}
 */
function buildPlaceholderDish(category) {
  return {
    name:     "Opción no disponible",
    category: category,
    kcal: 0, protein: 0, carbs: 0, fat: 0,
    cost: 0, prep: 0,
    mainProt: "none",
    taste:    "mixed",
    items:    []
  };
}

// ── Construcción del meal ─────────────────────────────────────────────────

/**
 * Convierte un plato de DISH_DB en un objeto meal listo para renderizar.
 * El coste de cada ingrediente viene AHORA de precio×gramos en la tienda
 * activa (js/core/pricing.js), no de repartir el dish.cost fabricado por
 * cuota de masa — así el coste total del meal es una suma real de
 * ingredientes tasados, coherente con cualquier supermercado.
 *
 * El kcal/protein/carbs/fat de cada ingrediente ya NO viene de repartir el
 * total del plato por cuota de gramos (bug real corregido 2026-08-13d, ver
 * cabecera de js/core/nutrition.js) — viene de
 * `computeDishIngredientNutrition()`: dato REAL verificado por ingrediente
 * cuando existe (js/data/ingredient-nutrition.js), remanente del plato
 * repartido SOLO entre los ingredientes sin resolver en caso contrario.
 *
 * @param {object} dish
 * @param {string} mealKey
 * @param {string} mealLabel
 * @param {object} target             - { kcal, protein, carbs, fat }
 * @param {string} [storeId]          - por defecto DEFAULT_STORE_ID
 * @param {number} [forcedScaleFactor] - si viene de la cascada de presupuesto
 *                                       (fase de simplificación); si no se
 *                                       da, se calcula del objetivo calórico
 *                                       como antes
 * @param {{reparto:boolean}} [opciones] - reparto: lo proteico y el hidrato
 *   a la medida de los macros de la toma (repartirPorMacros)
 * @returns {object} - meal con items, total, spent, prep
 */
function buildMealFromDish(dish, mealKey, mealLabel, target, storeId, forcedScaleFactor, opciones) {
  var rawScale = target.kcal / Math.max(dish.kcal, 1);
  var scaleFactor = (typeof forcedScaleFactor === "number")
    ? forcedScaleFactor
    : Math.min(MAX_PORTION_SCALE, Math.max(0.70, rawScale));
  // Ningún ingrediente por encima de lo que se come en una toma (topePorToma):
  // el plato entero se queda en esa escala, con sus proporciones. Las kcal del
  // día salen de las de la toma y su parte (MEAL_DEFS, plan-generator.js).
  var parte = 0;
  if (typeof MEAL_DEFS !== "undefined") MEAL_DEFS.forEach(function (d) { if (d.key === mealKey) parte = d.ratio; });
  var factorTope = (parte > 0) ? factorDeTopes(target.kcal / parte) : 1;
  scaleFactor = escalaConTopes(dish, scaleFactor, factorTope);

  var meal = {
    key:      mealKey,
    label:    mealLabel + " — " + dish.name,
    // Copiado del dish real (known issue #5): antes se dejaba sin definir
    // y render-insights.js caía SIEMPRE a adivinar la fuente proteica por
    // texto del label (extractMainProtFromLabel) en vez de usar el dato
    // real ya disponible aquí -- sigue existiendo un fallback por label
    // para entradas antiguas de despensa guardadas antes de este fix.
    mainProt: dish.mainProt,
    // dishName/taste (per-meal editing, 2026-08-20g): necesarios para
    // reconstruir usedState (diversidad) al re-elegir UNA sola toma de un
    // plan ya guardado -- ver regenerateSingleMeal() en plan-generator.js.
    dishName: dish.name,
    taste:    dish.taste,
    items:    []
  };

  var ingredientNutrition = computeDishIngredientNutrition(dish, scaleFactor);

  dish.items.forEach(function (ingredient, index) {
    var priceInfo = resolveIngredientPrice(ingredient.name, storeId);
    var grams = ingredient.g * scaleFactor;
    var nutrition = ingredientNutrition[index];
    meal.items.push({
      name:    ingredient.name,
      grams:   Math.round(grams),
      kcal:    round1(nutrition.kcal),
      protein: round1(nutrition.protein),
      carbs:   round1(nutrition.carbs),
      fat:     round1(nutrition.fat),
      cost:    round2(priceInfo.pricePer100g * grams / 100),
      prep:    dish.prep,
      ready:   false,
      taste:   dish.taste,
      // El PAPEL del ingrediente EN ESTA receta, si el plato lo declara
      // (js/data/dishes.js). Viaja con el item porque quien lo necesita
      // -- el redondeo a raciones y la pantalla -- ya no tiene el plato
      // delante. Sin declarar queda undefined, y entonces la ración es la
      // de siempre: el pan es rebanada salvo que la receta diga que ES el
      // bocadillo.
      papel:   ingredient.papel,
      priceSource: priceInfo.source, // 'catalog' | 'category' | 'default' — trazabilidad de confianza del PRECIO
      nutritionSource: nutrition.nutritionSource // 'real' | 'estimated' — trazabilidad de confianza de los MACROS (ver js/core/nutrition.js)
    });
  });

  if (opciones && opciones.reparto) repartirPorMacros(meal.items, target, factorTope);

  meal.total = getMealTotals(meal);
  meal.spent = round2(spentMeal(meal));
  meal.prep  = dish.prep;
  meal.store = storeId || DEFAULT_STORE_ID;
  return meal;
}

/**
 * Entre qué múltiplos de la escala del plato puede quedar lo proteico y lo
 * que es hidrato al repartir (repartirPorMacros).
 */
// Barrido con la auditoría de macros (12 perfiles x 8 semillas x 3 días):
// 0,6-1,6 deja los hidratos a un 16,5% de media; 0,5-2 a un 16,0% y mejora
// también kcal, proteína y grasa; 0,4-2,5 ya empeora (17,0%).
var REPARTO_MIN = 0.5;
var REPARTO_MAX = 2;
/** Parte de las kcal de una fila que la hace "lo proteico" / "el hidrato" del plato. */
var REPARTO_PROTEICO = 0.45;
var REPARTO_HIDRATO = 0.55;
/**
 * kcal por 100 g por debajo de las cuales un hidrato es verdura (zanahoria,
 * tomate, calabacín: 18-41), no el hidrato del plato (arroz cocido 130,
 * patata 77, pan 265). Sin esto la zanahoria subía a 439 g.
 */
var HIDRATO_KCAL_MIN_100G = 60;

/**
 * ¿Es esta fila el hidrato del plato (arroz, pasta, pan, patata, avena,
 * fruta dulce) y no verdura ni legumbre?
 * @param {object} it - fila de un meal (grams, kcal, protein, carbs)
 * @param {number} parte - parte mínima de las kcal que vienen de hidratos
 * @returns {boolean}
 */
function esHidratoDelPlato(it, parte) {
  if (!it || !(it.kcal > 0) || !(it.grams > 0)) return false;
  if (!(it.carbs * 4 >= parte * it.kcal)) return false;
  return it.kcal * 100 / it.grams >= HIDRATO_KCAL_MIN_100G;
}

/**
 * Reparte la ración de un plato entre lo proteico y el hidrato según los
 * macros de la toma (2026-12-16), en vez de escalarlo todo igual.
 *
 * ── Por qué ─────────────────────────────────────────────────────────────
 * Escalar el plato entero hasta las kcal de la toma arrastra sus
 * proporciones: los platos del catálogo llevan un 25-35% de kcal de
 * proteína, así que quien come 3.600 kcal con un 20% de proteína recibía
 * proteína de más (cara) e hidratos de menos, y con el presupuesto gastado
 * en pollo el día se quedaba corto de kcal. Medido: volumen a 20 € con el
 * 114% de su proteína, el 72% de sus hidratos y el 89% de sus kcal. Quien
 * define con mucha proteína, al revés. Una persona hace lo mismo en casa:
 * más arroz y el mismo filete, o media ración de pasta y más pollo.
 *
 * Resuelve las dos escalas (lo proteico, el hidrato) que llevan la toma a
 * su proteína y sus hidratos, con lo demás (verdura, aceite) tal cual, y
 * las deja entre REPARTO_MIN y REPARTO_MAX: el plato sigue siendo el plato.
 * Nada sube por encima de su tope de la toma (topePorToma).
 *
 * @param {object[]} items - filas del meal, se modifican en su sitio
 * @param {{protein:number, carbs:number}} target
 * @param {number} [factorTope]
 */
function repartirPorMacros(items, target, factorTope) {
  if (!items || !items.length || !target || !(target.protein > 0) || !(target.carbs > 0)) return;
  var grupoP = [], grupoC = [];
  var o = { protein: 0, carbs: 0 };
  items.forEach(function (it) {
    if (!(it.kcal > 0) || !(it.grams > 0)) return;
    if (it.protein * 4 >= REPARTO_PROTEICO * it.kcal) grupoP.push(it);
    else if (esHidratoDelPlato(it, REPARTO_HIDRATO)) grupoC.push(it);
    else { o.protein += it.protein; o.carbs += it.carbs; }
  });
  function suma(grupo, k) { return grupo.reduce(function (s, it) { return s + (it[k] || 0); }, 0); }
  var a11 = suma(grupoP, "protein"), a12 = suma(grupoC, "protein");
  var a21 = suma(grupoP, "carbs"),   a22 = suma(grupoC, "carbs");
  var bP = target.protein - o.protein, bC = target.carbs - o.carbs;
  var sP = 1, sC = 1;
  var det = a11 * a22 - a12 * a21;
  if (grupoP.length && grupoC.length && Math.abs(det) > 1e-6) {
    sP = (bP * a22 - a12 * bC) / det;
    sC = (a11 * bC - bP * a21) / det;
  } else if (grupoP.length && a11 > 0) {
    sP = (bP - a12) / a11;
  } else if (grupoC.length && a22 > 0) {
    sC = (bC - a21) / a22;
  } else {
    return;
  }
  function acotar(s) { return Math.min(REPARTO_MAX, Math.max(REPARTO_MIN, isFinite(s) ? s : 1)); }
  sP = acotar(sP);
  sC = acotar(sC);
  function escalar(it, s) {
    var tope = (typeof topePorToma === "function") ? topePorToma(it.name, factorTope) : null;
    if (tope && 1 < s && tope < it.grams * s) s = Math.max(1, tope / it.grams);
    if (Math.abs(s - 1) < 1e-3) return;
    it.grams   = Math.round(it.grams * s);
    it.kcal    = round1(it.kcal * s);
    it.protein = round1(it.protein * s);
    it.carbs   = round1(it.carbs * s);
    it.fat     = round1(it.fat * s);
    it.cost    = round2(it.cost * s);
  }
  grupoP.forEach(function (it) { escalar(it, sP); });
  grupoC.forEach(function (it) { escalar(it, sC); });
}

// ── Regla del 25% ────────────────────────────────────────────────────────

/**
 * Garantiza que ningún ítem individual supere capFraction (25% por
 * defecto) de las kcal diarias. Si lo supera, reduce ese ítem
 * proporcionalmente.
 *
 * @param {object[]} meals
 * @param {number}   totalKcal
 * @param {number}   [capFraction]
 */
function enforce25PercentRule(meals, totalKcal, capFraction) {
  const cap = totalKcal * (typeof capFraction === "number" ? capFraction : 0.25);
  meals.forEach(function (meal) {
    meal.items.forEach(function (item) {
      if (item.kcal > cap) {
        const f     = cap / item.kcal;
        item.grams   = round1(item.grams   * f);
        item.kcal    = round1(item.kcal    * f);
        item.protein = round1(item.protein * f);
        item.carbs   = round1(item.carbs   * f);
        item.fat     = round1(item.fat     * f);
        item.cost    = round2(item.cost    * f);
      }
    });
    meal.total = getMealTotals(meal);
    meal.spent = round2(spentMeal(meal));
  });
}

/**
 * Verificación PURA (no muta nada) de la regla del 25%.
 *
 * @param {object[]} meals
 * @param {number}   totalKcal
 * @param {number}   [capFraction]
 * @returns {object[]}
 */
function findCapViolations(meals, totalKcal, capFraction) {
  const cap = totalKcal * (typeof capFraction === "number" ? capFraction : 0.25);
  const violations = [];
  meals.forEach(function (meal) {
    meal.items.forEach(function (item) {
      if (item.kcal > cap + 0.5) {
        violations.push({ meal: meal.key, item: item.name, kcal: item.kcal, capKcal: round1(cap) });
      }
    });
  });
  return violations;
}