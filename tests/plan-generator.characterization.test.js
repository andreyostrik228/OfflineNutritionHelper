/**
 * tests/plan-generator.characterization.test.js
 * ─────────────────────────────────────────────────────────────────────────
 * FASE 0 — red de seguridad de characterization/golden-master sobre el
 * motor actual (generateDietPlan / dish-selector.js / plan-generator.js /
 * calculator.js), ANTES de empezar la migración progresiva de dishes.js
 * hacia productos reales de Mercadona.
 *
 * Objetivo explícito: NO fijar qué plato exacto elige el generador (usa
 * Math.random() como desempate real en dish-selector.js: diversityScore,
 * pickWeightedByScore, pickWeightedFromTop), sino fijar el CONTRATO
 * OBSERVABLE que el motor promete cumplir -- 5 comidas, presupuesto,
 * tiempo, cap25%, macros dentro de tolerancia, sin excepciones, y
 * CONSISTENCIA entre lo que `report` declara y lo que el plan realmente
 * contiene (plan-generator.js promete un "informe transparente" -- este
 * archivo comprueba esa promesa, no solo el resultado final).
 *
 * Dos tipos de test:
 *
 *   1. INVARIANTES POR PROPIEDAD (Math.random real, sin sembrar, N
 *      repeticiones por perfil) -- no fijan qué plato sale, fijan que
 *      ciertas propiedades se cumplen SIEMPRE para cualquier resultado que
 *      la aleatoriedad real produzca.
 *
 *   2. GOLDEN-MASTER DETERMINISTA (Math.random sembrado, ver
 *      tests/lib/seed-random.js) -- fija valores AGREGADOS exactos
 *      (kcal/protein/carbs/fat/cost/status/tierUsed) para un input y una
 *      semilla concretos. Deliberadamente NO fija nombres de plato ni de
 *      ingrediente (ver arriba) -- solo agregados, para no ser frágil ante
 *      qué candidato exacto gane la lotería ponderada. Valores capturados
 *      ejecutando el código real una vez (ver mensaje de la sesión que
 *      creó este archivo); si el algoritmo cambia a propósito, este test
 *      hay que actualizarlo a propósito, nunca debe cambiar en silencio.
 *
 * NO modifica dish-selector.js / plan-generator.js / dishes.js /
 * pricing.js / budget-presets.js / poc/** -- solo LEE y EJECUTA ese código
 * de producción real vía loadBrowserGlobals() (mismo patrón que
 * shopping-cost.test.js / budget-mode.test.js).
 * ─────────────────────────────────────────────────────────────────────────
 */

var assert = require("assert");
var path = require("path");
var loadBrowserGlobals = require("./lib/load-browser-globals").loadBrowserGlobals;
var seedRandomInContext = require("./lib/seed-random").seedRandomInContext;

function projPath(rel) {
  return path.join(__dirname, "..", rel);
}

var ENGINE_FILES = [
  projPath("js/data/dishes.js"),
  projPath("js/data/real-products.js"),
  projPath("js/data/packaging.js"),
  projPath("js/data/servings.js"),
  projPath("js/data/real-ingredient-matches.js"),
  projPath("js/data/ingredient-nutrition.js"),
  projPath("js/data/no-cook-classifier.js"),
  projPath("js/data/prices/mercadona.js"),
  projPath("js/data/budget-presets.js"),
  projPath("js/core/utils.js"),
  projPath("js/core/pricing.js"),
  projPath("js/core/servings.js"),
  projPath("js/core/nutrition.js"),
  projPath("js/core/budget.js"),
  projPath("js/core/calculator.js"),
  projPath("js/core/meal-helpers.js"),
  projPath("js/engine/dish-selector.js"),
  projPath("js/engine/plan-generator.js")
];

function freshEngineSandbox() {
  return loadBrowserGlobals(ENGINE_FILES);
}

var EXPECTED_MEAL_KEYS = ["breakfast", "lunch", "dinner", "snack", "snack2"];

// Con presupuesto bajo el día se genera SIN snacks a propósito
// (NO_SNACK_BUDGET_THRESHOLD en plan-generator.js, 2026-09-01): tres
// comidas de verdad en vez de cinco raciones pequeñas. No es un ahorro
// (se midió: la compra sale igual), es una decisión de calidad pedida por
// el usuario. El perfil "Presupuesto exacto muy ajustado" cae en esta rama.
var EXPECTED_MEAL_KEYS_NO_SNACKS = ["breakfast", "lunch", "dinner"];
var NO_SNACK_BUDGET = 10;
// Un objetivo MUY proteico tambien pasa a 3 tomas aunque el dinero llegue:
// los dos snacks son la parte del dia sin proteina y se comen las calorias
// que las comidas principales necesitan para llegar. Espeja la regla de
// mealDefsForBudget() en plan-generator.js.
var DENSE_TARGET_PROTEIN = 8;
var DENSE_TARGET_BUDGET_CEILING = 18;

/** Claves esperadas para un presupuesto dado. */
function expectedKeysFor(budget, profile) {
  var conPresupuesto = (typeof budget === "number");
  var densidad = (profile && profile.calories > 0)
    ? (100 * profile.protein / profile.calories) : 0;
  var tres = (conPresupuesto && budget < NO_SNACK_BUDGET)
    || (densidad >= DENSE_TARGET_PROTEIN && conPresupuesto && budget < DENSE_TARGET_BUDGET_CEILING);
  return tres ? EXPECTED_MEAL_KEYS_NO_SNACKS : EXPECTED_MEAL_KEYS;
}

// ── Perfiles representativos ─────────────────────────────────────────────
// Cubren los 3 objetivos (cut/recomp/bulk), los 3 presets de presupuesto +
// cantidad exacta, y los extremos de tiempo de cocina. No son "los únicos"
// perfiles válidos -- son una muestra razonable del espacio de entrada real
// del formulario (index.html: edad 14-90, peso 35-250, altura 130-230).
var PROFILES = [
  {
    name: "Corte, presupuesto Ajustado, cocina rápida",
    rawData: { age: 32, sex: "female", weight: 62, height: 165, activity: 1.375, workouts: 3, goal: "cut" },
    budgetMode: "small", budgetCustom: NaN, cookTime: 20, taste: "mixed"
  },
  {
    name: "Recomposición, presupuesto Equilibrado, cocina normal",
    rawData: { age: 27, sex: "male", weight: 78, height: 178, activity: 1.55, workouts: 4, goal: "recomp" },
    budgetMode: "medium", budgetCustom: NaN, cookTime: 30, taste: "mixed"
  },
  {
    name: "Volumen alto, presupuesto Amplio, cocina amplia",
    rawData: { age: 24, sex: "male", weight: 90, height: 188, activity: 1.725, workouts: 6, goal: "bulk" },
    budgetMode: "high", budgetCustom: NaN, cookTime: 35, taste: "savory"
  },
  {
    name: "Presupuesto exacto muy ajustado (caso límite)",
    rawData: { age: 45, sex: "female", weight: 68, height: 162, activity: 1.2, workouts: 1, goal: "cut" },
    budgetMode: "custom", budgetCustom: 2.5, cookTime: 20, taste: "mixed"
  },
  {
    name: "Tiempo de cocina mínimo (caso límite)",
    rawData: { age: 30, sex: "male", weight: 82, height: 180, activity: 1.55, workouts: 5, goal: "bulk" },
    budgetMode: "medium", budgetCustom: NaN, cookTime: 10, taste: "sweet"
  }
];

// Nº de veces que se genera el plan de CADA perfil con aleatoriedad real,
// para que las comprobaciones de invariantes se enfrenten varias veces a la
// lotería ponderada real de dish-selector.js y no solo a una tirada con
// suerte. 10 es suficiente para ejercitar la lotería sin ralentizar la
// suite (334 platos, filtrado en memoria -- cada llamada es rápida).
var ITERATIONS_PER_PROFILE = 10;

/**
 * @param {object} sandbox
 * @param {object} p - entrada de PROFILES
 * @returns {{ profile: object, data: object }}
 */
function buildProfileAndData(sandbox, p) {
  var profile = sandbox.calculateProfile(p.rawData);
  var budget = sandbox.resolveBudget({ budgetMode: p.budgetMode, budgetCustom: p.budgetCustom });
  var data = { budget: budget, cookTime: p.cookTime, taste: p.taste, store: "mercadona" };
  return { profile: profile, data: data };
}

function run(t) {
  // Un solo sandbox reutilizado para todas las corridas no deterministas:
  // DISH_DB/catálogos no se mutan entre llamadas a generateDietPlan (cada
  // meal/item se reconstruye desde cero en buildMealFromDish), así que
  // reutilizar el sandbox es seguro y evita reconstruirlo cientos de veces.
  var sandbox = freshEngineSandbox();

  // Precalcula TODAS las corridas de TODOS los perfiles una sola vez -- así
  // cada test de abajo solo LEE resultados ya generados, en vez de volver a
  // llamar a generateDietPlan por cada aserción. El nº de llamadas al motor
  // no depende de cuántos tests se escriban sobre estos mismos resultados.
  var runsByProfile = PROFILES.map(function (p) {
    var built = buildProfileAndData(sandbox, p);
    var runs = [];
    for (var i = 0; i < ITERATIONS_PER_PROFILE; i++) {
      runs.push(sandbox.generateDietPlan(built.profile, built.data));
    }
    return { def: p, profile: built.profile, data: built.data, runs: runs };
  });

  // ── 0. Integridad del plato: se sirve LO QUE DICE LA RECETA ──────────
  // Añadido 2026-09-02 tras encontrar que el plan servía platos a los que
  // les faltaba un ingrediente propio. Dos sitios BORRABAN ingredientes
  // cuando quedaban por debajo de un umbral: enforcePurchaseBudgetCap
  // (plan-generator.js) y removeLeastUsefulItem (meal-helpers.js). Los dos
  // elegían "el peor" por proteína/coste, criterio con el que una verdura
  // pierde SIEMPRE -- no tiene proteína y sí cuesta abrir una bolsa.
  //
  // Medido antes del arreglo, sobre 1.000 tomas: al 5,7% le faltaba un
  // ingrediente, y en 52 casos era justo el del nombre del plato ("Huevo
  // duro con zanahoria" sin zanahoria, "Jamón serrano con manzana" sin
  // manzana). Después: 0. Ahora los dos sitios solo REDUCEN, con suelo, y
  // el recorte de presupuesto además DESHACE cualquier recorte que no
  // abarate la compra de verdad.
  t.test("ninguna toma pierde un ingrediente de su receta (los dos recortes reducen, nunca borran)", function () {
    var missing = [];
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        result.meals.forEach(function (meal) {
          var dish = sandbox.DISH_DB.filter(function (d) { return d.name === meal.dishName; })[0];
          if (!dish) return;
          dish.items.forEach(function (ing) {
            var served = (meal.items || []).filter(function (x) { return x.name === ing.name; })[0];
            if (!served || !(served.grams > 0)) {
              missing.push(rp.def.name + " (run " + i + ") " + dish.name + " -> sin " + ing.name);
            }
          });
        });
      });
    });
    assert.deepStrictEqual(missing.slice(0, 6), [],
      missing.length + " toma(s) servidas sin un ingrediente de su propia receta");
  });

  // ── 1. Estructura: siempre 5 comidas, claves correctas, en orden ────────
  t.test("generateDietPlan devuelve las tomas correctas (5, o 3 sin snacks con presupuesto bajo) en orden, en los 5 perfiles x " + ITERATIONS_PER_PROFILE + " corridas", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        // result.meals es un array creado DENTRO del sandbox vm (realm
        // distinto al de Node) -- normalizar con JSON round-trip antes de
        // comparar contra un array literal del host, igual que ya hace
        // tests/shopping-cost.test.js con Array.from() para el mismo
        // problema (ver su comentario junto a "Array.from(): los arrays
        // creados dentro del sandbox...").
        var keys = JSON.parse(JSON.stringify(result.meals.map(function (m) { return m.key; })));
        assert.deepStrictEqual(
          keys, expectedKeysFor(rp.data.budget, rp.profile),
          rp.def.name + " (run " + i + "): claves de comida inesperadas: " + keys.join(",")
        );
      });
    });
  });

  // ── 2. Ausencia de excepciones / status fuera de enum ───────────────────
  t.test("generateDietPlan nunca devuelve report.status 'unavailable' (error interno) para los 5 perfiles representativos", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        assert.notStrictEqual(
          result.report.status, "unavailable",
          rp.def.name + " (run " + i + "): el motor reportó un error interno inesperado"
        );
        assert.ok(
          ["perfect", "adjusted", "minimal"].indexOf(result.report.status) !== -1,
          rp.def.name + " (run " + i + "): status fuera del enum esperado: " + result.report.status
        );
      });
    });
  });

  // ── 3. Presupuesto: nunca se supera sin que el informe lo reconozca ─────
  // El presupuesto es de COMPRA (purchaseCost, coste real de los paquetes
  // que hay que comprar), no de uso -- ver "Presupuesto: coste de compra,
  // no de uso" en la cabecera de plan-generator.js. Esta suite no carga
  // pantry.js, así que purchaseCost aquí es siempre sin descuento de
  // despensa (el caso "peor", más exigente para el generador).
  t.test("el coste de COMPRA total nunca supera el presupuesto más allá de tolerancia mínima, o el informe lo declara explícitamente", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        var overBudget = result.total.purchaseCost > rp.data.budget + 0.05;
        var reportsIt = result.report.violations.some(function (v) {
          return v.type === "budget" || v.type === "budget_infeasible";
        });
        assert.ok(
          !overBudget || reportsIt,
          rp.def.name + " (run " + i + "): coste de compra " + result.total.purchaseCost +
          " supera presupuesto " + rp.data.budget + " sin que el informe lo declare"
        );
      });
    });
  });

  // ── 4. Tiempo: ningún meal.prep supera cookTime + relajación del tier, o se declara ──
  t.test("ningún meal.prep supera cookTime + la relajación del tier realmente usado, o el informe lo declara", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        var tierDef = sandbox.RELAXATION_TIERS[result.report.tierUsed];
        var allowedPrep = isFinite(tierDef.prepAdd) ? rp.data.cookTime + tierDef.prepAdd : Infinity;

        result.meals.forEach(function (meal) {
          var overTime = meal.prep > allowedPrep + 0.01;
          var reportsIt = result.report.violations.some(function (v) {
            return v.type === "time" && v.meal === meal.key;
          });
          assert.ok(
            !overTime || reportsIt,
            rp.def.name + " (run " + i + ", " + meal.key + "): prep " + meal.prep +
            " min supera " + allowedPrep + " min (tier " + result.report.tierUsed + ") sin que el informe lo declare"
          );
        });
      });
    });
  });

  // ── 5. Cap 25% (o el % relajado del tier vigente) ────────────────────────
  // Nota de diseño descubierta escribiendo este test (ver informe de la
  // sesión): enforce25PercentRule se aplica DOS veces dentro de
  // attemptPlanAtTier, pero enforceBudgetCap corre DESPUÉS de la segunda
  // pasada y solo RECORTA otros ítems -- puede reducir total.kcal sin
  // tocar el ítem grande, con lo que su % respecto al total FINAL puede
  // quedar por encima del cap del tier sin que se vuelva a recortar ESE
  // ítem. Verificado empíricamente (500 corridas, perfil "recomposición
  // equilibrada"): quien SÍ detecta esto de forma consistente es
  // verifyPlanFeasibility -> findCapViolations(meals, total.kcal, 0.25)
  // (con 0.25 fijo, no el cap del tier), que lo añade a report.violations
  // como {type:'cap25', meal, item}. Por eso el test acepta el mismo
  // patrón de consistencia informe<->realidad que presupuesto/tiempo/
  // calorías, en vez de una cota estricta -- caracteriza el comportamiento
  // real (incluida esta interacción sutil), no lo que "debería" pasar.
  t.test("ningún ítem supera el cap25%/tier vigente más allá de tolerancia de redondeo, o el informe lo declara como violación cap25", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        var tierDef = sandbox.RELAXATION_TIERS[result.report.tierUsed];
        var cap = result.total.kcal * tierDef.cap25;

        result.meals.forEach(function (meal) {
          meal.items.forEach(function (item) {
            var overCap = item.kcal > cap + 1;
            var reportsIt = result.report.violations.some(function (v) {
              return v.type === "cap25" && v.meal === meal.key && v.item === item.name;
            });
            assert.ok(
              !overCap || reportsIt,
              rp.def.name + " (run " + i + ", " + meal.key + "): " + item.name +
              " tiene " + item.kcal + " kcal, supera el cap " + cap.toFixed(1) +
              " kcal (tier " + result.report.tierUsed + ", " + (tierDef.cap25 * 100) +
              "%) sin que el informe lo declare como cap25"
            );
          });
        });
      });
    });
  });

  // ── 6. Calorías/proteína dentro de tolerancia, o declaradas ──────────────
  t.test("el delta de calorías y de proteína respecto al perfil está dentro de la tolerancia del propio informe (15%), o queda declarado como violación", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        var kcalDeltaPct = Math.abs(result.total.kcal - rp.profile.calories) / Math.max(rp.profile.calories, 1);
        var reportsCalories = result.report.violations.some(function (v) { return v.type === "calories"; });
        assert.ok(
          kcalDeltaPct <= 0.15 + 0.001 || reportsCalories,
          rp.def.name + " (run " + i + "): desvío de calorías " + (kcalDeltaPct * 100).toFixed(1) +
          "% sin que el informe lo declare"
        );

        var proteinDelta = rp.profile.protein - result.total.protein;
        var reportsProtein = result.report.violations.some(function (v) { return v.type === "protein"; });
        assert.ok(
          proteinDelta <= 0.15 * rp.profile.protein + 0.01 || reportsProtein,
          rp.def.name + " (run " + i + "): déficit de proteína " + proteinDelta.toFixed(1) +
          " g sin que el informe lo declare"
        );
      });
    });
  });

  // ── 6b. Cordura de porciones (bug real 2026-08-26) ───────────────────────
  // El usuario recibió un plan con 1020 g de patata en un día Y la orden de
  // comprar DOS bolsas de 1 kg. Estos dos tests fijan que ninguna de las
  // dos cosas puede volver, sobre la aleatoriedad REAL (no sembrada) de
  // todos los perfiles -- son invariantes, no golden-masters.
  t.test("ningún ingrediente supera su tope diario de cordura (2,5x la mayor ración curada)", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        var caps = sandbox.getCuratedPortionCaps();
        var totals = {};
        result.meals.forEach(function (meal) {
          meal.items.forEach(function (item) {
            totals[item.name] = (totals[item.name] || 0) + item.grams;
          });
        });
        Object.keys(totals).forEach(function (name) {
          // Cota ABSOLUTA, independiente de PORTION_CAP_MULTIPLIER. Sin
          // ella este test sería tautológico: compara contra la misma
          // constante que configura el tope, así que subir la constante lo
          // haría pasar siempre. 800 g codifica la queja real del usuario
          // (recibió 1020 g de patata) con margen sobre el peor caso
          // medido tras el arreglo (625 g).
          assert.ok(
            totals[name] <= 800,
            rp.def.name + " (run " + i + "): " + name + " llega a " +
            Math.round(totals[name]) + " g en un solo día -- ración absurda"
          );

          if (!caps[name]) return;
          // +1 g de holgura: el reparto entre tomas redondea a gramo entero.
          assert.ok(
            totals[name] <= caps[name] + 1,
            rp.def.name + " (run " + i + "): " + name + " llega a " +
            Math.round(totals[name]) + " g, por encima del tope " + Math.round(caps[name]) + " g"
          );
        });
      });
    });
  });

  t.test("ningún ingrediente abre un paquete para usar menos del 20% de él", function () {
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        var totals = {};
        result.meals.forEach(function (meal) {
          meal.items.forEach(function (item) {
            totals[item.name] = (totals[item.name] || 0) + item.grams;
          });
        });
        Object.keys(totals).forEach(function (name) {
          var pkg = sandbox.resolvePackageInfo(name, "mercadona");
          if (!pkg || !pkg.packageSizeG) return;

          var packs = Math.ceil(totals[name] / pkg.packageSizeG);
          if (packs < 2) return;

          var lastPackUse = totals[name] - (packs - 1) * pkg.packageSizeG;
          assert.ok(
            lastPackUse > pkg.packageSizeG * 0.20,
            rp.def.name + " (run " + i + "): " + name + " pide " + Math.round(totals[name]) +
            " g con envases de " + pkg.packageSizeG + " g -- abre un paquete para usar solo " +
            Math.round(lastPackUse) + " g (" + Math.round(lastPackUse / pkg.packageSizeG * 100) + "%)"
          );
        });
      });
    });
  });

  // ── 7. Comportamiento por nivel de presupuesto ────────────────────────────
  // Convierte en test automático lo que hoy solo afirma la cabecera de
  // budget-presets.js ("Ajustado fuerza relajación pero nunca falla, Amplio
  // salió 'perfect' en los perfiles probados") -- sin modificar ese archivo.
  t.test("Amplio nunca produce budget_infeasible; small/medium/high/custom siempre devuelven un plan válido (nunca 'unavailable')", function () {
    var base = PROFILES[1]; // perfil de recomposición, neutro
    ["small", "medium", "high"].forEach(function (mode) {
      var built = buildProfileAndData(sandbox, Object.assign({}, base, { budgetMode: mode, budgetCustom: NaN }));
      for (var i = 0; i < ITERATIONS_PER_PROFILE; i++) {
        var result = sandbox.generateDietPlan(built.profile, built.data);
        assert.notStrictEqual(result.report.status, "unavailable", mode + " (run " + i + "): status 'unavailable'");
        if (mode === "high") {
          var infeasible = result.report.violations.some(function (v) { return v.type === "budget_infeasible"; });
          assert.ok(!infeasible, "high (run " + i + "): budget_infeasible inesperado con el preset Amplio");
        }
      }
    });
  });

  // ── Los días de un plan de varios días no son copias ───────────────────
  // Reportado el 2026-10-07: «мне выдало точно такой же план на 3 дня, один в
  // один». A 8 EUR/día un plan de 3 días salía con los TRES días idénticos en
  // 14 de cada 80 casos (hombre 78 kg ganando músculo; 4,3 platos distintos de
  // 9) desde que d781b41 (2026-09-08) subió el tope diario de los planes de
  // varios días: el puñado de platos más baratos cabía siempre y cada día
  // elegía los mismos. Ahora cada día evita los de los anteriores
  // (generateDietPlanDays / data.avoidDishNames), entre lo que YA cabe en el
  // presupuesto.
  function nombresDeLosDias(dias) {
    // Round-trip: los arrays del sandbox son de OTRO realm y deepStrictEqual
    // no los compara con los del host.
    return JSON.parse(JSON.stringify(Array.prototype.map.call(dias, function (d) {
      return Array.prototype.map.call(d.meals, function (m) { return m.dishName; });
    })));
  }

  t.test("a 8 EUR ningún plan de 3 días repite el mismo día tres veces, y hay variedad de verdad", function () {
    var s = freshEngineSandbox();
    var built = buildProfileAndData(s, {
      rawData: { age: 28, sex: "male", weight: 78, height: 178, activity: 1.55, workouts: 4, goal: "bulk" },
      budgetMode: "minimal", budgetCustom: NaN, cookTime: 30, taste: "mixed"
    });
    var iguales = 0, distintos = 0, tomas = 0, planes = 40;
    for (var seed = 1; seed <= planes; seed++) {
      seedRandomInContext(s, seed);
      var data = Object.assign({}, built.data, { planDays: 3 });
      var dias = nombresDeLosDias(s.generateDietPlanDays(built.profile, data, 3));
      var firmas = dias.map(function (d) { return d.slice().sort().join("|"); });
      if (firmas[0] === firmas[1] && firmas[1] === firmas[2]) iguales++;
      var todos = [].concat.apply([], dias);
      distintos += new Set(todos).size;
      tomas += todos.length;
    }
    assert.strictEqual(iguales, 0, "planes con los 3 días idénticos: " + iguales + " de " + planes);
    // Medido: sin el filtro 4,3 de 9 (48%); con él 8,7 de 9 (97%). El umbral
    // deja margen a la suerte sin dejar pasar el comportamiento viejo.
    assert.ok(distintos / tomas >= 0.85,
      "platos distintos " + (distintos / planes).toFixed(1) + " de " + (tomas / planes).toFixed(1) + ": los días vuelven a parecerse");
  });

  t.test("cada día de un plan de 3 días evita los platos de los anteriores cuando el presupuesto lo permite", function () {
    var s = freshEngineSandbox();
    var built = buildProfileAndData(s, PROFILES[1]);   // recomposición, presupuesto medio
    for (var seed = 1; seed <= 20; seed++) {
      seedRandomInContext(s, seed);
      var data = Object.assign({}, built.data, { planDays: 3 });
      var dias = nombresDeLosDias(s.generateDietPlanDays(built.profile, data, 3));
      var repetidos = dias[1].filter(function (n) { return dias[0].indexOf(n) !== -1; })
        .concat(dias[2].filter(function (n) { return dias[0].indexOf(n) !== -1 || dias[1].indexOf(n) !== -1; }));
      assert.deepStrictEqual(repetidos, [], "semilla " + seed + ": platos repetidos entre días: " + repetidos.join(", "));
    }
  });

  t.test("generateDietPlanDays no deja basura en `data` (app.js la guarda en los ajustes)", function () {
    var s = freshEngineSandbox();
    var built = buildProfileAndData(s, PROFILES[1]);
    var data = Object.assign({}, built.data, { planDays: 3 });
    s.generateDietPlanDays(built.profile, data, 3);
    assert.ok(!("avoidDishNames" in data), "avoidDishNames se queda en data y acabaría guardada en los ajustes");
    var data2 = Object.assign({}, built.data, { planDays: 3, avoidDishNames: ["x"] });
    s.generateDietPlanDays(built.profile, data2, 3);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(data2.avoidDishNames)), ["x"], "tiene que devolver lo que había");
    assert.ok(!("principalesDeAyer" in data), "lo principal de ayer (2026-11-06) tampoco se queda en data");
    assert.ok(!("techoDelDia" in data) && !("despensaDelPlan" in data), "ni el techo del día (2026-11-07) ni la despensa del plan");
  });

  // ── Un presupuesto para todo el plan (2026-11-07) ───────────────────────
  // El dueño: «главное чтобы в день выходило столько сколько сказали, а то что
  // первый день может быть 20€ а третий 5€ вообще пофиг». Ver la cabecera de
  // generateDietPlanDays.
  t.test("presupuesto del plan: la compra de 3 días no pasa de 3 x presupuesto, el día 1 puede gastar más y las tomas son las de siempre", function () {
    var s = freshEngineSandbox();
    var built = buildProfileAndData(s, PROFILES[1]);   // recomposición, presupuesto medio (16 €)
    var B = built.data.budget;
    var sobre = 0, dia1MasCaro = 0, repetidos = 0;
    for (var seed = 1; seed <= 6; seed++) {
      seedRandomInContext(s, 500 + seed);
      var data = Object.assign({}, built.data, { planDays: 3 });
      var dias = s.generateDietPlanDays(built.profile, data, 3);
      if (s.compraDeLosDias(dias, "mercadona", null) > 3 * B + 0.01) sobre++;
      if (dias[0].total.purchaseCost > B + 0.01) dia1MasCaro++;
      repetidos += s._platosRepetidosEntreDias(dias);
      var tomas = expectedKeysFor(s.budgetForPlanDays(B, 3), built.profile).length;
      dias.forEach(function (d, i) { assert.strictEqual(d.meals.length, tomas, "semilla " + seed + ", día " + (i + 1)); });
    }
    // Medido: ninguno por encima de 48 €, el día 1 compra 19,5-25 € en los 6 y
    // ningún plato repetido entre días.
    assert.strictEqual(sobre, 0, "planes por encima de 3 x " + B + " €");
    assert.ok(dia1MasCaro >= 4, "el día 1 compra más que su presupuesto en " + dia1MasCaro + " de 6");
    assert.ok(repetidos <= 1, "platos repetidos entre días: " + repetidos);
  });

  t.test("presupuesto del plan: el techo de cada día, sanitizeInputs y cómo se elige entre los dos intentos", function () {
    var s = freshEngineSandbox();
    // Día 2 de 3 a 10 €: 30, menos lo comprado (14), menos lo apartado para el día 3.
    assert.strictEqual(s.techoDelDiaDelPlan(10, 3, 1, 14, 0.7), 9);
    assert.strictEqual(s._diaUnoDeMas(1), 0, "un día suelto no tiene nada de más");
    var deMas = s._diaUnoDeMas(3);
    assert.ok(Math.abs(s.techoDelDiaDelPlan(10, 3, 0, 0, 1 - deMas / 2) - 10 * (1 + deMas)) < 1e-9, "el día 1, con lo de más");

    var perfil = { calories: 2400, protein: 150, carbs: 250, fats: 70 };
    var conTecho = s.sanitizeInputs(perfil, { budget: 10, planDays: 3, techoDelDia: 16 }).data;
    assert.strictEqual(conTecho.budget, 16, "el techo del día manda");
    assert.strictEqual(conTecho.budgetPorDia, 10);
    assert.strictEqual(conTecho.presupuestoTomas, s.budgetForPlanDays(10, 3), "las tomas, con el techo de siempre");
    assert.strictEqual(s.sanitizeInputs(perfil, { budget: 10, planDays: 1, techoDelDia: 16 }).data.budget, 10, "un día suelto no tiene techo del plan");
    assert.strictEqual(s.sanitizeInputs(perfil, { budget: 10, planDays: 3, techoDelDia: -4 }).data.budget, 0.01, "sin nada que gastar, no «15 por defecto»");

    function dia(platos, kcal, prot) {
      return { meals: platos.map(function (n) { return { dishName: n, items: [] }; }), total: { kcal: kcal, protein: prot } };
    }
    var repe = [dia(["A", "B"], 2000, 150), dia(["C", "A"], 2000, 150), dia(["A", "D", "D"], 2000, 150)];
    assert.strictEqual(s._platosRepetidosEntreDias(repe), 2, "«A» el día 2 y el 3; «D» dos veces el mismo día no cuenta");
    var plan = { porDia: 10, planDays: 3, store: "mercadona", despensaReal: null, profile: { calories: 2000, protein: 150 } };
    var sinRepe = [dia(["A"], 1800, 120), dia(["B"], 1800, 120), dia(["C"], 1800, 120)];
    assert.strictEqual(s._esMejorPlanDeDias(sinRepe, repe, plan), true, "antes que la proteína, no repetir platos");
    var mejor = [dia(["A"], 2000, 150), dia(["B"], 2000, 150), dia(["C"], 2000, 150)];
    assert.strictEqual(s._esMejorPlanDeDias(mejor, sinRepe, plan), true, "sin repetir los dos, el que se queda menos corto");
    assert.strictEqual(s._esMejorPlanDeDias(sinRepe, mejor, plan), false);
  });

  // ── Lo principal, distinto en el día y de la misma toma de ayer (2026-11-06) ──
  // Queja del dueño: «каждый день я ем по сути одно и то же утром днём и
  // вечером, на следующий день также». El plato ya no se repetía, lo de dentro
  // sí: «Lentejas con verduras y arroz» de comida y «Crema de lentejas» de
  // cena. Medido con este mismo perfil (recomposición, 16 EUR, 15 planes de 3
  // días): comida y cena con la misma proteína o la misma base, 27 de 45 días
  // antes y 0 después; la misma toma que ayer, 35 de 150 antes y 14 después.
  // Ver _conVariedad en dish-selector.js.
  function compartenLoPrincipal(s, a, b) {
    var A = s.principalesDeLosPlatos([a]), B = s.principalesDeLosPlatos([b]);
    return Object.keys(A).some(function (k) { return B[k] === true; });
  }

  t.test("variedad: lo principal de un plato es su proteína, lo que la aporta y su base, sin el pan", function () {
    var s = freshEngineSandbox();
    function claves(nombre) {
      var d = s.DISH_DB.filter(function (x) { return x.name === nombre; })[0];
      assert.ok(d, "falta el plato «" + nombre + "» en el catálogo");
      return JSON.parse(JSON.stringify(s.principalesDelPlato(d)));
    }
    var estofado = claves("Lentejas estofadas con muslos de pollo");
    assert.ok(estofado.indexOf("p:pollo") !== -1 && estofado.indexOf("i:Lentejas cocidas") !== -1,
      "pollo Y lentejas: " + estofado.join(", "));
    assert.ok(claves("Pollo con arroz").indexOf("b:arroz") !== -1, "el arroz es su base");
    assert.ok(claves("Crema de lentejas con pan integral").indexOf("p:legumbre") !== -1, "las legumbres, juntas");
    assert.ok(!claves("Tostadas con queso fresco y tomate").some(function (k) { return /pan/i.test(k); }), "el pan no cuenta");
    assert.ok(compartenLoPrincipal(s, "Sardinas con pasta y verduras salteadas", "Garbanzos con pasta y verduras salteadas"),
      "dos platos de pasta comparten la base");
  });

  t.test("variedad: comida y cena casi nunca llevan la misma proteína ni la misma base", function () {
    var s = freshEngineSandbox();
    var built = buildProfileAndData(s, PROFILES[1]);
    var dias = 0, comparten = 0, pares = 0, comoAyer = 0;
    for (var seed = 1; seed <= 15; seed++) {
      seedRandomInContext(s, seed);
      var data = Object.assign({}, built.data, { planDays: 3 });
      var plan = s.generateDietPlanDays(built.profile, data, 3);
      var porDia = Array.prototype.map.call(plan, function (d) {
        var por = {};
        Array.prototype.forEach.call(d.meals, function (m) { por[m.key] = m.dishName; });
        return por;
      });
      porDia.forEach(function (por, i) {
        if (por.lunch && por.dinner) {
          dias++;
          if (compartenLoPrincipal(s, por.lunch, por.dinner)) comparten++;
        }
        if (i === 0) return;
        Object.keys(por).forEach(function (k) {
          if (!porDia[i - 1][k]) return;
          pares++;
          if (compartenLoPrincipal(s, porDia[i - 1][k], por[k])) comoAyer++;
        });
      });
    }
    assert.ok(comparten / dias <= 0.12, "comida y cena comparten lo principal en " + comparten + " de " + dias + " días (antes, 27 de 45)");
    assert.ok(comoAyer / pares <= 0.15, "la misma toma que ayer comparte lo principal en " + comoAyer + " de " + pares + " (antes, 35 de 150)");
  });

  t.test("variedad: si lo que no repite da mucha menos proteína, se repite (la proteína manda)", function () {
    var s = freshEngineSandbox();
    function plato(nombre, protein) { return { name: nombre, protein: protein }; }
    var repite = plato("repite", 40), flojo = plato("flojo", 10), bueno = plato("bueno", 36);
    var vale = function (d) { return d.name !== "repite"; };
    var protDe = function (d) { return d.protein; };
    var nombres = function (l) { return JSON.parse(JSON.stringify(l.map(function (d) { return d.name; }))); };
    assert.deepStrictEqual(nombres(s._preferirSinPerderProteina([repite, flojo], vale, protDe, 40)), ["repite", "flojo"],
      "solo queda algo flojo: se deja repetir");
    assert.deepStrictEqual(nombres(s._preferirSinPerderProteina([repite, flojo, bueno], vale, protDe, 40)), ["bueno"],
      "hay algo que no repite y llega: solo eso");
    assert.deepStrictEqual(nombres(s._preferirSinPerderProteina([repite, flojo], vale, protDe, 10)), ["flojo"],
      "con un objetivo de 10 g, el flojo ya llega");
  });

  t.test("un plan de UN día es exactamente el de siempre: sin lista de platos vistos no cambia nada", function () {
    var a = freshEngineSandbox(), b = freshEngineSandbox();
    var builtA = buildProfileAndData(a, PROFILES[1]), builtB = buildProfileAndData(b, PROFILES[1]);
    seedRandomInContext(a, 99); seedRandomInContext(b, 99);
    var viejo = a.generateDietPlan(builtA.profile, builtA.data);
    var nuevo = b.generateDietPlanDays(builtB.profile, builtB.data, 1)[0];
    assert.deepStrictEqual(nombresDeLosDias([nuevo]), nombresDeLosDias([viejo]));
    assert.strictEqual(nuevo.total.kcal, viejo.total.kcal);
  });

  // ── 8-9. Golden-master determinista (Math.random sembrado) ───────────────
  // Recapturados por CUARTA vez el 2026-08-19, tras suavizar el reparto
  // secuencial a mitad de fuerza (SEQUENCING_BLEND_RATIO=0.5, ver esa
  // constante y "Reparto secuencial del presupuesto" en la cabecera de
  // plan-generator.js). El recorte proporcional a plena fuerza (probado
  // primero) reducía violaciones de calorías un 53% pero costaba ~20pp de
  // cobertura de platos en desayuno/comida y subía un 25% las violaciones
  // de cap25 -- contradecía el objetivo de conservar diversidad, así que
  // se sustituyó por `blendedCap` (mitad de camino entre hardCap y
  // fairShareCap) tras confirmarlo con el stress-test de 1000
  // generaciones (sesión 2026-08-19d, ver STATE.md). Cambia otra vez qué
  // plato gana la lotería para la MISMA semilla -- de nuevo el caso "si el
  // algoritmo cambia a propósito, hay que actualizar el golden-master a
  // propósito, nunca en silencio". El techo duro real (data.budget) NUNCA
  // cambió -- purchaseCost sigue por debajo de cada budget real
  // (14.54/20€ y 20.68/28€). Los 7 tests de invariantes/contrato #1-7 de
  // este mismo archivo NO se tocaron y siguen pasando sin cambios.
  // Golden-masters de ambos tests recapturados dos veces esta sesión:
  // 2026-08-20d (known issue #7, packaging.js) y de nuevo 2026-08-20e
  // (known issue #1 -- 23 dishes con un dish.kcal internamente
  // inconsistente con su propio protein/carbs/fat corregidos, ver
  // "Auditoría Atwater del nivel de plato" más abajo). Corregir dish.kcal
  // cambia el `scaleFactor` de esos platos en buildMealFromDish()
  // (`target.kcal / dish.kcal`), lo que puede cambiar qué candidato gana
  // la lotería ponderada para la misma semilla -- exactamente el mismo
  // tipo de recaptura ya documentado varias veces en este archivo, aquí
  // el cambio real está en los DATOS, no en el algoritmo de selección en
  // sí. Los 7 tests de invariantes/contrato #1-7 de este mismo archivo NO
  // se tocaron y siguen pasando sin cambios en ninguna de las dos
  // recapturas.
  // ── RECAPTURA 2026-08-26: cordura de porciones ────────────────────────
  // applyPortionSanity() (plan-generator.js) añade un post-pase que topa
  // las raciones diarias, COMPENSA las kcal que el tope se lleva, y ajusta
  // al borde de envase. Cambio DELIBERADO del algoritmo, así que estos
  // agregados se recapturan a propósito, no en silencio.
  //
  // Los dos golden-masters se acercan a su objetivo, no se alejan:
  //   seed=42: 3039.0 -> 2822.1 kcal (objetivo 2822: +7,7% -> exacto)
  //   seed=7:  3332.1 -> 3793.2 kcal (objetivo 3871: -13,9% -> -2,0%)
  // seed=7 pasa de tierUsed 1/"adjusted" a 0/"perfect" y pierde su
  // violación cap25 justamente porque ya no depende de una ración enorme
  // de arroz para llegar a las calorías.
  //
  // Los 7 tests de invariantes #1-7 NO se tocaron y siguen pasando.
  // ── RECAPTURA 2026-08-31: nutrición real por ingrediente (USDA FDC) ───
  // 31 roles pasaron de sin resolver a resueltos con valores de USDA
  // FoodData Central (cebolla, ajo, plátano, brócoli, salmón, tempeh,
  // avena, pasta/arroz/cuscús/trigo sarraceno cocidos, etc.). Cambian los
  // macros por ingrediente -> cambia scaleFactor en buildMealFromDish ->
  // otra composición gana la lotería para la misma semilla. Cambio en los
  // DATOS, no en el algoritmo; los 7 tests de contrato NO se tocaron.
  //   seed=42: 2822.1 -> 2884.1 kcal (objetivo 2822: +2,2%), y pasa de
  //            tierUsed 2/"adjusted" a 0/"perfect", 0 violaciones.
  //   seed=7:  3793.2 -> 3795.2 kcal (objetivo 3871: -2,0%), sin cambio de
  //            tier ni de estado.
  // ── RECAPTURA 2026-08-31b: 14 platos españoles nuevos (T4) ───────────
  // dishes.js pasa de 334 a 348 platos. El pool de la lotería crece, así
  // que otra composición gana para seed=7. seed=42 NO se movió. Cambio en
  // los DATOS (catálogo), no en el algoritmo; los 7 tests de contrato y el
  // invariante de tolerancia de calorías (#6, sobre muchas semillas)
  // siguen pasando.
  //   seed=7: 3795.2 -> 3351.2 kcal, items [3,3,3,2,3] -> [3,4,4,2,2],
  //           sigue "perfect"/tier 0, 0 violaciones, dentro de la
  //           tolerancia del 15% del propio informe.
  // ── RECAPTURA 2026-09-01c: no repetir plato dentro del mismo día ─────
  // Cambia el ALGORITMO, no solo los datos (a diferencia de las dos
  // recapturas anteriores): pickDish ahora FILTRA los platos que ya salen
  // hoy en vez de solo penalizarlos. La penalización (-10 en
  // diversityScore) se perdía en la rama `tight`, donde la diversidad pesa
  // 1: el 14% de los planes repetía un plato, casi siempre el snack, porque
  // snack y snack2 comparten categoría. Medido tras el filtro: 0 de 200 a
  // 8 EUR y 0 de 200 a 16 EUR, con las kcal y el coste medios intactos.
  //
  //   seed=42: 2664.0 -> 2747.9 kcal, compra 12,67 -> 13,99 EUR, vuelve a tier 0
  //   seed=7:  3825.0 -> 3756.2 kcal, compra 18,77 -> 19,50 EUR, sigue "perfect"

  // ── RECAPTURA 2026-09-01b: 16 platos llanos (proteína + guarnición) ──
  // dishes.js 348 -> 364. Antes NO había ni un solo plato principal de dos
  // ingredientes (los 42 que había eran todos snacks) ni gречka con carne:
  // faltaba justo "pollo con arroz", que es lo que come medio mundo. Los
  // nuevos entran de verdad en la selección -- seed=42 elige "Cerdo con
  // pasta" y seed=7 "Pollo con trigo sarraceno".
  //
  //   seed=42: 2790.8 -> 2664.0 kcal, compra 13,11 -> 12,67 €, pasa a tier 1
  //   seed=7:  3797.0 -> 3825.0 kcal, compra 19,49 -> 18,77 €, vuelve a tier 0 "perfect"
  // Cambia el CATÁLOGO, no el algoritmo.

  // ── RECAPTURA 2026-09-01: tramos de presupuesto 8/12/16/20 ───────────
  // Los presets cambiaron de 15/20/28 a 8/12/16/20 (js/data/budget-presets.js),
  // así que estos dos perfiles se generan ahora con MENOS dinero: seed=42
  // pasa de 20 € a 16 € y seed=7 de 28 € a 20 €. Con menos presupuesto el
  // motor elige otros platos -- es exactamente lo que debe pasar.
  //
  // Cambia el DATO de entrada, no el algoritmo: la puntuación en modo
  // "equilibrado" (el de estos perfiles) es idéntica byte a byte, porque el
  // nuevo eje de prioridad suma 0 salvo en "saciante"/"proteína".
  //
  //   seed=42: 2884.1 -> 2790.8 kcal, compra 19,03 € -> 13,11 €, sigue "perfect"
  //   seed=7:  3351.2 -> 3797.0 kcal, compra 19,49 €, pasa a tier 2 "adjusted"
  //            (con 20 € en vez de 28 hace falta relajar para llegar a 3.800)
  // Ninguno tiene violaciones: los dos planes siguen siendo válidos.
  t.test("INVARIANTE: ningun plato se repite dentro del mismo dia", function () {
    // snack y snack2 comparten categoria, asi que compiten por los mismos
    // platos: era ahi donde se colaba el 14% de repeticiones.
    runsByProfile.forEach(function (rp) {
      rp.runs.forEach(function (result, i) {
        // "Opción no disponible" NO es un plato repetido: es el marcador de
        // que a esa toma no se le encontró NADA. Que aparezca dos veces
        // significa que el presupuesto no da para dos tomas, no que el
        // selector haya repetido. Se excluye del invariante (2026-09-02:
        // salió al corregir los precios, cuando el perfil de 2,50 EUR/día
        // dejó de poder montar ni media comida -- que es la verdad).
        var names = result.meals.map(function (m) { return m.dishName; })
          .filter(function (n) { return n !== "Opción no disponible"; });
        var seen = {};
        names.forEach(function (n) {
          assert.ok(!seen[n], rp.def.name + " (run " + i + "): plato repetido en el mismo dia -> " + n);
          seen[n] = true;
        });
      });
    });
  });

  t.test("golden-master (seed=42): recomposición/Equilibrado -- agregados exactos del resultado actual", function () {
    var s = freshEngineSandbox();
    seedRandomInContext(s, 42);
    var built = buildProfileAndData(s, PROFILES[1]);
    var result = s.generateDietPlan(built.profile, built.data);

    // JSON round-trip: normaliza arrays/objetos creados en el sandbox vm
    // (realm distinto) antes de comparar contra literales del host -- ver
    // comentario del test #1 más arriba para el motivo completo.
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result.meals.map(function (m) { return m.key; }))), EXPECTED_MEAL_KEYS);
    // RECAPTURADO el 2026-09-02 (4), con los datos que el USUARIO comprobó
    // uno a uno en la tienda: abrió la ficha de los 85 ingredientes y anotó
    // el precio y el peso reales. 49 pesos de envase y 9 precios corregidos.
    //
    // Los pesos eran lo que más fallaba, y casi siempre en la misma
    // dirección: el envase modelado era una porción imaginaria en vez del
    // formato que se vende. Una coliflor son 1,04 kg, no 500 g; un
    // calabacín 403 g, no 200; el ajo se compra en malla de 250 g, no por
    // dientes de 5 g; la piña entera pesa 1,83 kg. Y las latas van por peso
    // ESCURRIDO (sardinas 2 x 84 g, atún 6 x 60 g), que es lo que se come.
    //
    // ── RECAPTURADO OTRA VEZ el 2026-09-02 (5): los 3 fantasmas ─────────
    // Salen del catálogo trigo sarraceno, tempeh y picada de pavo, que
    // Mercadona NO VENDE (comprobado hoja a hoja), y entra "Carne picada
    // mixta". Son 27 platos renombrados, así que la lotería ponderada
    // reparte distinto para la MISMA semilla -- el caso de siempre: el
    // cambio es deliberado y en los DATOS, no en el algoritmo.
    //
    // Es mejor plan que el anterior, no peor:
    //   kcal      2795.1 -> 2809.1  (objetivo 2822: -0,95% -> -0,46%)
    //   compra    15,91 -> 14,96 EUR (tope 16, sigue por debajo)
    //   proteína  186,9 -> 199,2 g   (objetivo 156, de sobra)
    // Lo que empeora es la ETIQUETA: perfect/tier 0 -> adjusted/tier 1. El
    // motor necesita un escalón más de relajación para cuadrar el día
    // porque ya no puede tirar de los platos inexistentes. Se apunta tal
    // cual en vez de disimularlo: `violations` sigue vacío y el tope duro
    // de presupuesto nunca se toca.
    // ── RECAPTURADO el 2026-09-02 (6): carne y pescado por su MEDIA ────
    // El usuario abrió la ficha del cerdo en la tienda y no cuadraba: la
    // app cobraba el precio de UN corte ("Filetes lomo de cerdo cabeza",
    // 6,30 EUR/kg) como si fuera "el" cerdo, y al no tener envase cobraba
    // solo los gramos usados. Ahora nueve roles de carne/pescado usan el
    // precio MEDIO de sus cortes reales y el peso MEDIO de la bandeja.
    //
    // Este día mejora en lo que importa: 2809,1 -> 2821,9 kcal sobre un
    // objetivo de 2822 (queda a 0,1 kcal) y la compra baja de 14,96 a
    // 14,21 EUR. La proteína cae de 199,2 a 151,9 g -- por debajo del
    // objetivo de 156 por primera vez, aunque dentro de tolerancia
    // (`violations` sigue vacío): con la bandeja entera, la carne sale
    // cara y el motor la cambia por huevos, sardinas y salchichas.
    // ── RECAPTURADO el 2026-09-07 (7): +60 platos PRINCIPALES ──────────
    // Segundo intento del lote 1. El primero se revirtio (ver 60a475f): se
    // midio un lote, se regenero otro y se publico el segundo con los
    // numeros del primero. Ahora se mide lo que se publica, con
    // scripts/generar-platos/probar_lote.js ANTES de tocar el repo.
    //
    // Este lote es SOLO comida y cena, porque aislarlo lo dejo claro:
    //   base 374                    corte violan 53,0%   perfect 12,5%
    //   +40 solo comida/cena              53,0%          12,5%   <- cero
    //   +20 solo desayuno/snack           67,0%           8,0%
    // Los veinte platos ligeros eran toda la regresion.
    //
    // Esta semilla EMPEORA y se apunta tal cual: el dia se pasa del
    // presupuesto por 0,77 EUR y baja a "minimal" con violacion `budget`,
    // cuando antes cuadraba en "adjusted" sin violaciones. Concuerda con el
    // agregado del perfil sobre 200 semillas, que tambien sube de 3,5% a
    // 5,5% de dias con violacion.
    //
    // Se acepta porque el mismo agregado mejora en lo demas: proteina media
    // 154,7 -> 157,6 g y dias "perfect" 60% -> 68%. El motor declara la
    // violacion en vez de esconderla, que es el contrato.
    // (2026-11-06: con un acompañamiento en la comida, ver abajo; y otra vez
    // ese día, con la variedad de lo principal, ver abajo.)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result.meals.map(function (m) { return m.items.length; }))), [5, 3, 3, 3, 2]);
    // ── RECAPTURADO el 2026-09-13: raciones que se pueden servir ───────
    // applyServingQuantization() redondea cada fila a una ración de casa
    // (un yogur, media pieza, un cuarto de bote) y el redondeo es REAL: los
    // macros y el precio salen de la cantidad redondeada. Cambio deliberado
    // del algoritmo, así que se recaptura a propósito.
    //
    // Esta semilla MEJORA en lo que de verdad apretaba, el dinero:
    //   compra     16,77 ->  16,26 EUR (tope 16: se pasa de 0,77 a 0,26)
    //   kcal      2752,1 -> 2756,7  (objetivo 2822: -2,5% -> -2,3%)
    //   prot       197,4 ->  197,2  (objetivo 156, de sobra las dos veces)
    // Sigue "minimal"/tier 0 con su violación de presupuesto, un tercio de
    // grande. La otra semilla empeora -- ver su propio comentario, no se
    // compensan entre ellas.
    //
    // Recapturado una segunda vez el 2026-09-14, al bajar el puñado de
    // almendras de 25 g a 20 para que cuadre con lo que dice una receta ya
    // publicada (ver js/data/servings.js). Cambia la ración de almendras,
    // así que la lotería reparte distinto para la MISMA semilla.
    //
    // ── RECAPTURADO el 2026-11-06: lo que se come de una vez ────────────
    // Tope por toma de cada ingrediente (topePorToma) y acompañamientos (pan,
    // fruta, un lácteo) donde el día se queda corto, en vez de estirar el
    // plato. Cambio deliberado del algoritmo. El día deja de pasarse del
    // presupuesto (16,26 -> 14,83 EUR, tope 16) y pasa de «minimal» a
    // «perfect» sin violaciones; las kcal bajan de 2.756,7 a 2.661 (objetivo
    // 2.822: -2,3% -> -5,7%, dentro de tolerancia) y la proteína de 197,2 a
    // 144 g (objetivo 156: de +26% a -8%).
    //
    // ── RECAPTURADO otra vez el 2026-11-06: lo principal, distinto ──────
    // Ninguna toma repite la proteína ni la base (arroz, pasta...) de otra
    // del mismo día si hay otra cosa que quepa y no pierda proteína
    // (_conVariedad en dish-selector.js). Cambio deliberado del algoritmo:
    // la lotería reparte distinto para la MISMA semilla. Este día mejora:
    //   kcal       2661 -> 2684,6  (objetivo 2822: -5,7% -> -4,9%)
    //   proteína   144  -> 151,4 g (objetivo 156: -8% -> -3%)
    //   grasa      92,9 -> 76,8 g
    //   compra     14,83 -> 15,97 EUR (tope 16, sigue por debajo)
    // Sigue «perfect»/tier 0 sin violaciones.
    //
    // ── RECAPTURADO el 2026-12-16: el reparto de macros ──────────────────
    // Lo proteico y el hidrato de cada plato a la medida de la toma
    // (repartirPorMacros), cada toma corrige lo que se desviaron las
    // anteriores (objetivoDeLaToma), los hidratos cuentan al elegir plato y
    // los de más se cambian por proteína. Cambio deliberado del algoritmo.
    // Mejora en las cuatro cifras (objetivo 2822 kcal, P156 C400 G66):
    //   kcal      2684,6 -> 2769   (-4,9% -> -1,9%)
    //   proteína   151,4 -> 156,7  (-3% -> +0,4%)
    //   hidratos   343,3 -> 357,4  (-14% -> -11%)
    //   grasa       76,8 -> 73,1   (+16% -> +10%)
    //   compra     15,97 -> 15,81 EUR (tope 16)
    assert.strictEqual(result.total.kcal, 2769);
    assert.strictEqual(result.total.protein, 156.7);
    assert.strictEqual(result.total.carbs, 357.4);
    assert.strictEqual(result.total.fat, 73.1);
    assert.strictEqual(result.total.cost, 6.53);
    assert.strictEqual(result.total.purchaseCost, 15.81);
    assert.strictEqual(result.report.status, "perfect");
    assert.strictEqual(result.report.tierUsed, 0);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result.report.violations)), []);
  });

  t.test("golden-master (seed=7): volumen alto/Amplio -- agregados exactos del resultado actual", function () {
    var s = freshEngineSandbox();
    seedRandomInContext(s, 7);
    var built = buildProfileAndData(s, PROFILES[2]);
    var result = s.generateDietPlan(built.profile, built.data);

    assert.deepStrictEqual(JSON.parse(JSON.stringify(result.meals.map(function (m) { return m.key; }))), EXPECTED_MEAL_KEYS);
    // RECAPTURADO el 2026-09-02 (4) -- ver el comentario del golden-master
    // de seed=42. Baja a adjusted/tier 1: con los envases reales, un día de
    // volumen dentro de 20 EUR va más justo. Es la verdad, no una regresión.
    //
    // RECAPTURADO OTRA VEZ el 2026-09-02 (5), misma causa que seed=42: los
    // 27 platos renombrados al quitar sarraceno/tempeh/pavo picado.
    //   kcal      3863 -> 3871,1  (objetivo 3871: -0,21% -> CLAVADO)
    //   compra    18,46 -> 19,34 EUR (tope 20, sigue por debajo)
    //   proteína  223,6 -> 185,3 g   (objetivo 171, sigue por encima)
    // Sube a tier 2 por lo mismo que seed=42 y se anota igual. La proteína
    // cae 38 g porque el día que gana la lotería ahora es de garbanzos y
    // frutos secos en vez de carne, pero sigue sobre el objetivo y
    // `violations` sigue vacío.
    // ── RECAPTURADO el 2026-09-02 (6) -- ver seed=42 ───────────────────
    // Este es el caso incómodo y se apunta tal cual: el plan SE PASA del
    // presupuesto, 20,54 EUR sobre 20, y baja a minimal/tier 4.
    //
    // No es que el motor mienta: declara la violación "budget" con su
    // exceededBy, que es exactamente el contrato que exigen
    // budget-purchase.test.js y budget-mode.test.js ("si se pasa, que lo
    // diga"). Lo que se rompe no es una promesa, es la suerte de esta
    // semilla.
    //
    // La causa es el GRANULADO DE ENVASE, no el precio de la carne: este
    // día no lleva ni un gramo de carne de bandeja. Son cinco tomas con
    // cinco básicos distintos (avena, lentejas, garbanzos, edamame,
    // yogur) y por tanto cinco paquetes enteros -- 6,82 EUR de comida
    // usada dentro de 20,54 EUR de compra. Medido en 150 generaciones,
    // pasa en el 4% de los días de 20 EUR (antes, 1%).
    // ── RECAPTURADO el 2026-09-07 (7): +60 platos PRINCIPALES ──────────
    // Misma causa que seed=42, y aqui sale el mejor dia que ha dado nunca
    // este golden-master. El caso incomodo que se documentaba arriba --
    // pasarse del presupuesto y caer a minimal/tier 4 -- desaparece:
    //
    //   kcal        3831,2 -> 3871,1 sobre un objetivo de 3871 (clavado)
    //   proteina    188,6 -> 241,0 g
    //   compra      20,54 -> 19,50 EUR (tope 20: deja de pasarse)
    //   estado      minimal/tier 4 -> PERFECT/tier 0
    //   violations  [budget +0,54] -> ninguna
    //
    // No se lea como que el perfil entero mejora: sobre 200 semillas los
    // dias "perfect" de volumen BAJAN del 68% al 64% y la proteina media
    // cae de 216,3 a 214,4 g. Los principales nuevos son mas densos en
    // proteina y por tanto mas caros por kcal, y un dia de 3871 kcal con
    // 20 EUR va justo. Esta semilla tiene suerte; el perfil paga un poco.
    // ── RECAPTURADO el 2026-10-17: lote de 40 platos nuevos ──────────────
    // Una comida de volumen pasa de 3 a 4 ingredientes: el plato nuevo que
    // gana la lotería en esta semilla lleva cuatro. El juez de probar_lote
    // (200 semillas) da volumen: violaciones +1,0 y días perfectos -3,5, justo
    // en el umbral de rechazo. Se anota aquí para que se vea.
    //
    //   kcal       3723,9 -> 3665,1 sobre un objetivo de 3871
    //   proteína   235,4 -> 235,5 g
    //   hidratos   464,4 -> 534,4 g
    //   grasa      99,6  -> 60,8 g
    //   coste      9,51  -> 10,53 EUR
    //   compra     19,15 -> 19 EUR
    //   estado, tier y violations no cambian.
    // (2026-11-06: con acompañamientos en el desayuno y la comida, ver abajo;
    // y otra vez ese día, con la variedad de lo principal, ver abajo.)
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result.meals.map(function (m) { return m.items.length; }))), [4, 5, 4, 2, 2]);
    // ── RECAPTURADO el 2026-09-13: raciones que se pueden servir ───────
    // Mismo cambio que en el golden-master de seed=42, y aquí EMPEORA. Se
    // escribe con su cifra porque es la verdad y porque el otro mejora: no
    // se compensan, son dos hechos.
    //   kcal    3871,1 -> 3655,9  (objetivo 3871: exacto -> -5,6%)
    //   compra   19,50 ->  19,15 EUR (tope 20, sigue por debajo)
    //   prot     241,0 ->  232,7 g   (objetivo 171, de sobra las dos veces)
    // Sigue "perfect"/tier 0 y sin violaciones: -5,6% cabe en la tolerancia
    // de kcal del tramo más estricto (10%). El motivo es estructural y no
    // se puede afinar con una constante: un día de 3.871 kcal se arma con
    // raciones grandes, y redondear cada una a la unidad de casa quita más
    // de lo que quita en un día pequeño. Medido sobre 200 semillas el
    // perfil ENTERO no empeora -- días "perfect" 64% -> 70% --, así que
    // esta semilla concreta cae del lado malo del redondeo.
    // ── RECAPTURADO el 2026-09-14: la barra se mide por cuartos ────────
    // `pan blanco` pasa de "rebanada de 25 g" a "cuarto de barra" (ver
    // js/data/servings.js). Esta semilla lleva pan blanco en la cena, así
    // que su ración se redondea a otra cantidad: ahora sale 1 barra entera.
    // Cambio DELIBERADO de datos, se recaptura a propósito.
    //
    // Y MEJORA, que es lo que hay que mirar:
    //   kcal   3655,9 -> 3723,9  (objetivo 3871: -5,6% -> -3,8%)
    //   prot    232,7 ->  235,4  (objetivo 171, de sobra las dos veces)
    //   compra  19,15 ->  19,15  (tope 20, ni un céntimo de diferencia)
    // Sigue "perfect"/tier 0 y sin violaciones.
    //
    // ── RECAPTURADO el 2026-11-06: lo que se come de una vez ────────────
    // Mismo cambio que en seed=42. Aquí las kcal bajan, y se dice con su
    // cifra: 3.665,1 -> 3.323 (objetivo 3.871: -5,3% -> -14,2%, todavía
    // dentro de la tolerancia del 15%), porque el día ya no se llena con
    // raciones que no se come nadie y lo que lo completa (fruta, lácteo, pan)
    // se queda en el presupuesto (19,66 EUR de 20). La proteína, 235,5 ->
    // 208,7 g (objetivo 171, de sobra). Sigue «perfect» y sin violaciones.
    //
    // ── RECAPTURADO otra vez el 2026-11-06: lo principal, distinto ──────
    // Mismo cambio que en seed=42. Las kcal vuelven cerca del objetivo:
    // 3.323 -> 3.709,5 (objetivo 3.871: -14,2% -> -4,2%), proteína 208,7 ->
    // 204,3 g (objetivo 171), compra 19,66 -> 19,87 EUR (tope 20). Lo que
    // empeora es la etiqueta, y se apunta: «perfect»/tier 0 -> «adjusted»/
    // tier 1, un escalón de relajación para cuadrar el día. Sin violaciones.
    //
    // ── RECAPTURADO el 2026-12-16: el reparto de macros ──────────────────
    // Mismo cambio que en seed=42 (objetivo 3871 kcal, P171 C614 G81). El
    // reparto mejora y las kcal bajan un poco, y se dice con su cifra:
    //   kcal      3709,5 -> 3606,3  (-4,2% -> -6,8%, dentro de tolerancia)
    //   proteína   204,3 -> 195,9   (+19% -> +15%)
    //   hidratos   501,3 -> 517,7   (-18% -> -16%)
    //   grasa       94,4 -> 76,6    (+17% -> -5%)
    //   compra     19,87 -> 19,96 EUR (tope 20)
    // La etiqueta vuelve a «perfect»/tier 0, sin violaciones.
    assert.strictEqual(result.total.kcal, 3606.2999999999997);
    assert.strictEqual(result.total.protein, 195.9);
    assert.strictEqual(result.total.carbs, 517.7);
    assert.strictEqual(result.total.fat, 76.6);
    assert.strictEqual(result.total.cost, 11.92);
    assert.strictEqual(result.total.purchaseCost, 19.96);
    assert.strictEqual(result.report.status, "perfect");
    assert.strictEqual(result.report.tierUsed, 0);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(result.report.violations)), []);
  });

  // ── Lo que sobra de un día sirve a los demás (2026-10-27) ──────────────
  // Con la despensa y la caducidad cargadas, como en la web: sin pantry.js
  // el coste de compra no mira ninguna despensa y no habría nada que probar.
  function sandboxConDespensa() {
    return loadBrowserGlobals(ENGINE_FILES.concat([
      projPath("js/data/shelf-life.js"), projPath("js/data/product-storage.js"),
      projPath("js/core/expiry.js"), projPath("js/core/pantry.js")
    ]));
  }
  function igual(a, b, msg) { assert.strictEqual(JSON.stringify(a), JSON.stringify(b), msg); }
  function dia(filas) { return { meals: [{ key: "lunch", items: filas.map(function (f) { return { name: f[0], grams: f[1] }; }) }] }; }

  t.test("despensaDelPlan(): lo que sobra de un envase pasa al día siguiente, y lo de casa se come primero", function () {
    var s = sandboxConDespensa();
    var avena = s.normalizeIngredientKey("Avena");
    var caja = s.resolvePackageInfo("Avena", "mercadona").packageSizeG;
    var uno = s.despensaDelPlan([dia([["Avena", 200]])], "mercadona", {}, {});
    assert.strictEqual(uno.siguiente[avena].grams, caja - 200, "el día 2 empieza con lo que sobra de la caja");
    var dos = s.despensaDelPlan([dia([["Avena", 200]]), dia([["Avena", 100]])], "mercadona", {}, {});
    igual(dos.lotes.map(function (l) { return [l.key, l.grams, l.desde, l.ultimo]; }), [[avena, caja - 300, 0, 1]]);
    // Menú común de 2: se compra el doble y el motor ve lo de UNA ración.
    var doble = s.despensaDelPlan([dia([["Avena", 200]])], "mercadona", {}, { raciones: 2 });
    assert.strictEqual(doble.siguiente[avena].grams, (caja - 400) / 2);
    // Lo que ya hay en casa cubre primero y no es «sobra de la compra».
    var casa = {};
    casa[avena] = { grams: 300, displayName: "Avena" };
    var conCasa = s.despensaDelPlan([dia([["Avena", 200]])], "mercadona", casa, {});
    assert.strictEqual(conCasa.siguiente[avena].grams, 100);
    igual(conCasa.lotes, []);
  });

  t.test("varios días: desde el día 2 el motor ve lo que sobra de los anteriores, y no lo deja en `data`", function () {
    var s = sandboxConDespensa();
    var built = buildProfileAndData(s, PROFILES[2]);
    var aprovecha = 0;
    for (var seed = 1; seed <= 6; seed++) {
      seedRandomInContext(s, seed);
      built.data.planDays = 3;
      var dias = s.generateDietPlanDays(built.profile, built.data, 3);
      assert.strictEqual("despensaDelPlan" in built.data, false, "la despensa del día no se queda en data");
      dias.slice(1).forEach(function (d) {
        var solo = s.computeDayPurchaseCost(d.meals, "mercadona", {}).purchaseCost;
        if (d.total.purchaseCost < solo - 0.01) aprovecha++;
      });
    }
    assert.ok(aprovecha > 0, "algún día 2 o 3 tendría que pagar menos gracias a lo que sobró antes");
  });

  t.test("rellenarConLoPagado(): un día corto sube de ración entera con lo ya pagado, sin comprar nada", function () {
    var s = sandboxConDespensa();
    function fila(nombre, gramos) {
      var n = s.resolveIngredientNutrition(nombre);
      var f = gramos / 100;
      return { name: nombre, grams: gramos, kcal: n.kcal * f, protein: n.protein * f, carbs: n.carbs * f, fat: n.fat * f, cost: 0.5 };
    }
    var meals = [
      { key: "lunch", items: [fila("Arroz blanco cocido", 360), fila("Pechuga de pollo", 200)] },
      { key: "snack", items: [fila("Yogur griego ligero", 125)] },
      { key: "dinner", items: [fila("Pasta cocida", 360)] }
    ];
    meals.forEach(function (m) { m.total = s.getMealTotals(m); });
    var kcalAntes = {};
    meals.forEach(function (m) { m.items.forEach(function (it) { kcalAntes[it.name] = it.kcal; }); });
    var antes = s.sumMeals(meals).kcal;
    var compraAntes = s.computeDayPurchaseCost(meals, "mercadona", {}).purchaseCost;
    var objetivo = antes * 1.2;
    var res = s.rellenarConLoPagado(meals, objetivo, "mercadona", {});
    assert.ok(res.changed, "había hueco y lo pagado da para llenarlo");
    var despues = s.sumMeals(meals).kcal;
    assert.ok(antes < despues && despues <= objetivo * 1.03, antes + " -> " + despues + " (objetivo " + objetivo + ")");
    assert.strictEqual(s.computeDayPurchaseCost(meals, "mercadona", {}).purchaseCost, compraAntes, "no compra nada");
    meals.forEach(function (m) {
      m.items.forEach(function (it) {
        var u = s.resolveServingUnit(it.name, "mercadona");
        if (u && u.g > 0) {
          var cuenta = it.grams / u.g;
          assert.ok(Math.abs(cuenta * 2 - Math.round(cuenta * 2)) < 0.02 || Math.abs(cuenta * 3 - Math.round(cuenta * 3)) < 0.02,
            it.name + ": " + it.grams + " g no es una ración de casa");
        }
        // Lo que el relleno sube no puede pasar del 25% del día (cap25); lo
        // que ya pasaba antes no es cosa suya.
        if (kcalAntes[it.name] + 0.5 < it.kcal) assert.ok(it.kcal <= despues * 0.25 + 0.5, it.name + " pasa del 25% del día");
      });
    });
    // Sin hueco no se toca.
    assert.strictEqual(s.rellenarConLoPagado(meals, despues, "mercadona", {}).changed, false);
  });

  // ── El reparto de macros (2026-12-16) ─────────────────────────────────
  // «Исправь сначала это»: el plan con platos salía con el reparto que
  // trajeran los platos (volumen con el 72% de sus hidratos, definición de
  // mujer con el 150%). Tres piezas, cada una con su prueba.

  function plano(x) { return JSON.parse(JSON.stringify(x)); }

  function filaDe(s, nombre, gramos) {
    var n = s.resolveIngredientNutrition(nombre);
    var f = gramos / 100;
    var precio = s.resolveIngredientPrice(nombre, "mercadona");
    return { name: nombre, grams: gramos, kcal: n.kcal * f, protein: n.protein * f, carbs: n.carbs * f, fat: n.fat * f,
      cost: (precio && precio.pricePer100g ? precio.pricePer100g : 0) * f };
  }

  t.test("objetivoDeLaToma(): la primera toma, su parte fija; las siguientes corrigen lo que se desvió el día", function () {
    var s = sandboxConDespensa();
    var perfil = { calories: 2000, protein: 150, carbs: 200, fats: 60 };
    var nada = { kcal: 0, protein: 0, carbs: 0, fat: 0 };
    var primera = plano(s.objetivoDeLaToma(perfil, 0.25, 1, 1, nada));
    igual(primera, { kcal: 500, protein: 37.5, carbs: 50, fat: 15 }, "sin nada elegido, perfil x ratio, como siempre");
    // Un desayuno de pan y fruta: hidratos de más, proteína de menos.
    var llevado = { kcal: 500, protein: 15, carbs: 95, fat: 12 };
    var segunda = s.objetivoDeLaToma(perfil, 0.25, 1, 0.75, llevado);
    assert.ok(segunda.carbs < 200 * 0.25, "la comida pide menos hidratos que su parte fija: " + segunda.carbs);
    assert.ok(segunda.protein > 150 * 0.25, "y más proteína: " + segunda.protein);
    // Nunca por debajo de la mitad de su parte ni por encima de 1,6 veces.
    var pasado = s.objetivoDeLaToma(perfil, 0.25, 1, 0.75, { kcal: 1900, protein: 10, carbs: 400, fat: 5 });
    assert.ok(pasado.carbs >= 200 * 0.25 * 0.5 - 1e-9, "con los hidratos del día ya pasados, al menos la mitad de su parte");
    assert.ok(pasado.protein <= 150 * 0.25 * 1.6 + 1e-9, "y la proteína, como mucho 1,6 veces su parte");
  });

  t.test("repartirPorMacros(): más hidrato y menos proteína si la toma lo pide, sin tocar la verdura ni pasar del tope", function () {
    var s = sandboxConDespensa();
    var items = [filaDe(s, "Pechuga de pollo", 200), filaDe(s, "Arroz blanco cocido", 150), filaDe(s, "Zanahoria", 100)];
    var antes = plano(items);
    // Una toma de volumen: poca proteína para tanto hidrato.
    s.repartirPorMacros(items, { protein: 35, carbs: 90 }, 1);
    assert.ok(items[0].grams < antes[0].grams, "el pollo baja: " + antes[0].grams + " -> " + items[0].grams);
    assert.ok(items[1].grams > antes[1].grams, "el arroz sube: " + antes[1].grams + " -> " + items[1].grams);
    assert.strictEqual(items[2].grams, 100, "la zanahoria es verdura, no el hidrato del plato");
    assert.ok(items[0].grams >= antes[0].grams * 0.5 - 1 && items[1].grams <= antes[1].grams * 2 + 1, "entre la mitad y el doble");
    var tope = s.topePorToma("Arroz blanco cocido", 1);
    assert.ok(items[1].grams <= Math.max(tope, antes[1].grams), "el arroz no pasa de su tope de la toma (" + tope + " g)");
    // Los macros siguen a los gramos.
    assert.ok(Math.abs(items[1].carbs / items[1].grams - antes[1].carbs / antes[1].grams) < 1e-3);
    // Sin objetivo de proteína o de hidratos, no se toca nada.
    var otra = [filaDe(s, "Pechuga de pollo", 200)];
    s.repartirPorMacros(otra, { protein: 0, carbs: 90 }, 1);
    assert.strictEqual(otra[0].grams, 200);
  });

  t.test("cambiarHidratosPorProteina(): con hidratos de más y proteína de menos, baja el hidrato y sube lo proteico, sin legumbre ni más gasto", function () {
    var s = sandboxConDespensa();
    var meals = [
      { key: "lunch", items: [filaDe(s, "Pasta cocida", 360), filaDe(s, "Pechuga de pollo", 120)] },
      { key: "dinner", items: [filaDe(s, "Lentejas cocidas", 300), filaDe(s, "Pan blanco", 125)] }
    ];
    meals.forEach(function (m) { m.total = s.getMealTotals(m); });
    var t0 = s.sumMeals(meals);
    var perfil = { calories: t0.kcal, protein: t0.protein * 1.4, carbs: t0.carbs * 0.7 };
    var presupuesto = 100;
    assert.ok(s.cambiarHidratosPorProteina(meals, perfil, "mercadona", {}, presupuesto), "había algo que cambiar");
    var t1 = s.sumMeals(meals);
    assert.ok(t1.carbs < t0.carbs, "bajan los hidratos: " + t0.carbs + " -> " + t1.carbs);
    assert.ok(t1.protein > t0.protein, "sube la proteína: " + t0.protein + " -> " + t1.protein);
    assert.ok(t1.kcal >= perfil.calories * 0.9, "sin dejar el día corto de kcal: " + t1.kcal);
    var lentejas = meals[1].items.filter(function (it) { return it.name === "Lentejas cocidas"; })[0];
    assert.strictEqual(lentejas.grams, 300, "la legumbre es la proteína de un plan barato: no se baja");
    assert.ok(s.computeDayPurchaseCost(meals, "mercadona", {}).purchaseCost <= presupuesto);
    // Con los hidratos en su sitio, nada.
    var bien = { calories: t1.kcal, protein: t1.protein, carbs: t1.carbs };
    assert.strictEqual(s.cambiarHidratosPorProteina(meals, bien, "mercadona", {}, presupuesto), false);
  });
}

module.exports = { run: run };
