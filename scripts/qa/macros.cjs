// Macros del plan con platos frente al objetivo, por perfil, medido en el MOTOR (sin navegador).
//   node scripts/qa/macros.cjs <raiz-del-proyecto> [semillas=12] [dias=3]     (la raíz suele ser «.»)
//   env: PERFILES=a,b (filtra por nombre)  DETALLE=1 (un plan de ejemplo por perfil)
//        SET='{"CONSTANTE":valor}' (cambia una constante del motor para un barrido)
// Cada línea: media [mín p10 .. p90 máx] de lo que sale / objetivo. Al final, el desvío medio de los
// 12 perfiles en kcal, proteína, hidratos y grasa, y los días con las kcal a más de ±8%.
// Medido el 2026-12-16 (10 semillas, 3 días): antes del reparto de macros kcal 0,094  prot 0,133
// hidr 0,281  grasa 0,167, fuera 164/360; después kcal 0,073  prot 0,117  hidr 0,169  grasa 0,144, fuera 132.
// Para comparar con el motor de otro commit: git archive <commit> js tests | tar -x -C copia, y pasa esa raíz.

// Desvío medio de todos los perfiles (|media - 1|), para comparar dos motores de un vistazo.
var _desvio = { kcal: 0, prot: 0, carb: 0, grasa: 0 }, _fuera = 0, _n = 0;
var path = require("path");
var raiz = path.resolve(process.argv[2] || ".");
var SEM = Number(process.argv[3] || 12);
var DIAS = Number(process.argv[4] || 3);
var load = require(path.join(raiz, "tests/lib/load-browser-globals")).loadBrowserGlobals;
var seed = require(path.join(raiz, "tests/lib/seed-random")).seedRandomInContext;
function p(rel) { return path.join(raiz, rel); }
var FICHEROS = ["js/data/dishes.js", "js/data/real-products.js", "js/data/packaging.js", "js/data/servings.js",
  "js/data/real-ingredient-matches.js", "js/data/ingredient-nutrition.js", "js/data/no-cook-classifier.js",
  "js/data/prices/mercadona.js", "js/data/budget-presets.js", "js/core/utils.js", "js/core/pricing.js",
  "js/core/servings.js", "js/core/nutrition.js", "js/core/budget.js", "js/core/calculator.js",
  "js/core/meal-helpers.js", "js/engine/dish-selector.js", "js/engine/plan-generator.js"].map(p);

var BASE = { cookTime: 60, cookTimeCadaToma: false, taste: "savory", cuisine: "espanola", kcalPropias: null,
  budgetMode: "custom", budgetCustom: 0 };
function perfil(nombre, d) { return { nombre: nombre, data: Object.assign({}, BASE, d) }; }
var PERFILES = [
  perfil("H95 volumen 20e proteina", { age: 41, sex: "male", weight: 95, height: 182, activity: 1.725, workouts: 5, goal: "bulk", budget: 20, priority: "protein" }),
  perfil("H95 volumen 20e equilibrio", { age: 41, sex: "male", weight: 95, height: 182, activity: 1.725, workouts: 5, goal: "bulk", budget: 20, priority: "balanced" }),
  perfil("H95 volumen 12e equilibrio", { age: 41, sex: "male", weight: 95, height: 182, activity: 1.725, workouts: 5, goal: "bulk", budget: 12, priority: "balanced" }),
  perfil("H80 mantener 12e equilibrio", { age: 30, sex: "male", weight: 80, height: 178, activity: 1.55, workouts: 3, goal: "maintain", budget: 12, priority: "balanced" }),
  perfil("H80 definir 16e equilibrio", { age: 30, sex: "male", weight: 80, height: 178, activity: 1.55, workouts: 3, goal: "cut", budget: 16, priority: "balanced" }),
  perfil("H80 recomp 12e barato", { age: 30, sex: "male", weight: 80, height: 178, activity: 1.55, workouts: 3, goal: "recomp", budget: 12, priority: "cheap" }),
  perfil("M62 definir 8e saciedad", { age: 34, sex: "female", weight: 62.5, height: 165, activity: 1.375, workouts: 2, goal: "cut", budget: 8, priority: "satiety", cookTime: 10, taste: "sweet" }),
  perfil("M62 definir 12e equilibrio", { age: 34, sex: "female", weight: 62.5, height: 165, activity: 1.375, workouts: 2, goal: "cut", budget: 12, priority: "balanced" }),
  perfil("M55 mantener 10e equilibrio", { age: 26, sex: "female", weight: 55, height: 162, activity: 1.55, workouts: 3, goal: "maintain", budget: 10, priority: "balanced" }),
  perfil("M70 volumen 16e equilibrio", { age: 28, sex: "female", weight: 70, height: 170, activity: 1.55, workouts: 4, goal: "bulk", budget: 16, priority: "balanced" }),
  perfil("H70 mantener 8e barato", { age: 22, sex: "male", weight: 70, height: 175, activity: 1.375, workouts: 2, goal: "maintain", budget: 8, priority: "cheap" }),
  perfil("H110 definir 20e proteina", { age: 45, sex: "male", weight: 110, height: 185, activity: 1.375, workouts: 3, goal: "cut", budget: 20, priority: "protein" })
];
if (process.env.PERFILES) {
  var quiero = process.env.PERFILES.split(",");
  PERFILES = PERFILES.filter(function (x) { return quiero.some(function (q) { return x.nombre.indexOf(q) !== -1; }); });
}

function est(lista) {
  var s = lista.slice().sort(function (a, b) { return a - b; });
  var m = s.reduce(function (a, b) { return a + b; }, 0) / s.length;
  return { media: m, min: s[0], max: s[s.length - 1], p10: s[Math.floor(s.length * 0.1)], p90: s[Math.floor(s.length * 0.9)] };
}
function f(x) { return x.toFixed(2); }
function linea(nombre, e) { return nombre + " " + f(e.media) + " [" + f(e.min) + " " + f(e.p10) + " .. " + f(e.p90) + " " + f(e.max) + "]"; }

console.log("perfil | objetivo | kcal/obj | prot/obj | carb/obj | grasa/obj | estados");
PERFILES.forEach(function (pf) {
  var n = load(FICHEROS);
  if (process.env.SET) { var o = JSON.parse(process.env.SET); Object.keys(o).forEach(function (k) { n[k] = o[k]; }); }
  var datos = Object.assign({}, pf.data);
  var prof = n.calculateProfile(datos);
  var K = [], P = [], C = [], G = [], estados = {}, fueraKcal = 0, dias = 0, ejemplo = null;
  for (var sd = 1; sd <= SEM; sd++) {
    seed(n, sd * 7919 + 13);
    var d = Object.assign({}, datos, { planDays: DIAS, dayIndex: 0 });
    var plan = n.generateDietPlanDays(prof, d, DIAS);
    plan.forEach(function (dia) {
      var t = dia.total;
      K.push(t.kcal / prof.calories); P.push(t.protein / prof.protein); C.push(t.carbs / prof.carbs); G.push(t.fat / prof.fats);
      var st = (dia.report && dia.report.status) || "?";
      estados[st] = (estados[st] || 0) + 1;
      dias++;
      if (Math.abs(t.kcal / prof.calories - 1) > 0.08) fueraKcal++;
    });
    if (!ejemplo) ejemplo = plan;
  }
  _n++; _fuera += fueraKcal;
  [["kcal", K], ["prot", P], ["carb", C], ["grasa", G]].forEach(function (x) { _desvio[x[0]] += Math.abs(est(x[1]).media - 1); });
  console.log(pf.nombre + " | " + prof.calories + " kcal P" + prof.protein + " C" + prof.carbs + " G" + prof.fats +
    "\n   " + linea("kcal", est(K)) + " | fuera de ±8%: " + fueraKcal + "/" + dias +
    "\n   " + linea("prot", est(P)) + "\n   " + linea("carb", est(C)) + "\n   " + linea("grasa", est(G)) +
    "\n   estados " + JSON.stringify(estados));
  if (process.env.DETALLE) {
    ejemplo.forEach(function (dia, i) {
      console.log("   día " + (i + 1) + ": " + Math.round(dia.total.kcal) + " kcal P" + Math.round(dia.total.protein) + " C" + Math.round(dia.total.carbs) + " G" + Math.round(dia.total.fat));
      dia.meals.forEach(function (m) {
        console.log("      " + m.key + " " + (m.dishName || m.label) + " | " + Math.round(m.total.kcal) + " kcal P" + Math.round(m.total.protein) + " C" + Math.round(m.total.carbs) + " G" + Math.round(m.total.fat) +
          " | " + (m.items || []).map(function (it) { return it.name + " " + Math.round(it.grams || it.g || 0); }).join(", "));
      });
    });
  }
});

console.log("DESVIO MEDIO  kcal " + (_desvio.kcal / _n).toFixed(3) + "  prot " + (_desvio.prot / _n).toFixed(3) +
  "  hidr " + (_desvio.carb / _n).toFixed(3) + "  grasa " + (_desvio.grasa / _n).toFixed(3) + "  fuera de ±8%: " + _fuera);
