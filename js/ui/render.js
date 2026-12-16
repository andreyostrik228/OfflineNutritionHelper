/**
 * js/ui/render.js
 * ─────────────────────────────────────────────────────────────────────────
 * Capa de presentación: dibuja en el DOM las tarjetas de resumen de macros
 * y las tarjetas de cada toma del día.
 *
 * Depende de:
 *   js/core/utils.js        (round0, round2, escapeHtml)
 *   js/core/meal-helpers.js (getMealTotals)
 *   js/core/pricing.js      (normalizeIngredientKey, resolvePurchaseCost,
 *                            DEFAULT_STORE_ID) — resolvePurchaseCost es la
 *                            ÚNICA fuente de verdad para "cuántos paquetes
 *                            hacen falta y cuánto cuestan" (misma función
 *                            que usan budget.js/la lista de la compra/el
 *                            recorte de presupuesto) — ver "Coste de uso
 *                            vs. de compra" abajo
 *   js/data/packaging.js    (PACKAGING_CATALOGS) — opcional; si no está
 *                            cargado, se muestra todo en gramos como antes.
 *
 * ── Coste de uso vs. de compra, por ingrediente (2026-08-08b, corregido 2026-08-13b) ─
 * Cada fila de ingrediente en una tarjeta de comida mostraba SOLO su
 * usageCost (precio × gramos usados) — nunca lo que ese ingrediente suma a
 * la compra real de hoy (el paquete/unidad entero). Un usuario podía ver
 * "€0.30" junto a 100g de yogur sin saber que en caja va a pagar €3.00 por
 * el bote entero. renderFoodRow muestra AMBOS, con etiqueta explícita
 * ("consumo" / "Ng paquete") — nunca se sustituye uno por otro, ver la
 * distinción completa en la cabecera de js/core/pricing.js.
 *
 * **Bug real corregido 2026-08-13b** (reportado por el usuario con un
 * ejemplo real: Plátano 144g mostraba "€0.17 consumo" pero "€0.14
 * paquete" — consumo > paquete, matemáticamente imposible): la primera
 * versión de esto usaba `resolvePackageInfo().packagePrice`, que es el
 * precio de UN SOLO envase/unidad, no de los que hacen falta para cubrir
 * `item.grams`. Un plátano pesa ~120g de media; una toma escalada a 144g
 * necesita 2 plátanos (`packagesToBuy=2`), pero se mostraba el precio de
 * 1 solo. Ahora se usa `resolvePurchaseCost(item.name, item.grams,
 * storeId)` — la MISMA función autoritativa que ya usan
 * `computeDayPurchaseCost()` (budget.js), la lista de la compra y el
 * recorte de presupuesto — que ya calcula `packagesToBuy` y
 * `purchaseCost = packagesToBuy × packagePrice` correctamente. Por
 * construcción de esa función, `purchaseCost >= usageCost` SIEMPRE (nunca
 * hace falta comprar menos gramos de los que un paquete entero cubre), así
 * que esta inconsistencia ya no puede volver a ocurrir — no es una
 * corrección puntual del caso del plátano, es estructural. De paso, esto
 * elimina una SEGUNDA fuente del mismo bug: `formatPurchaseLine`/
 * `formatRealMatchPurchaseLine` recalculaban `packagesNeeded` con un
 * margen del 15% propio (una heurística de texto que nunca se sincronizó
 * con el cálculo estricto de `resolvePurchaseCost`) — ahora usan
 * `purchase.packagesToBuy` directamente, una sola fuente de verdad para
 * cantidad Y precio, nunca dos cálculos de paquetes que puedan divergir.
 *
 * ── Proteína/carbos/grasas por ingrediente (2026-08-13d) ──────────────────
 * La sesión 2026-08-13c había QUITADO el desglose P/C/G por ingrediente al
 * descubrir que era un reparto del total del PLATO por cuota de gramos, no
 * la composición real de cada ingrediente (bug real: "Plátano" mostrando
 * proteína/grasa del cacahuete de su mismo plato). Esa sesión posterior
 * (2026-08-13d) resolvió la causa de raíz — js/core/nutrition.js ahora da
 * kcal/protein/carbs/fat REALES por ingrediente cuando existe un producto
 * verificado (50/81 roles, js/data/ingredient-nutrition.js) — así que el
 * desglose vuelve a mostrarse, pero SOLO para los ingredientes con
 * `item.nutritionSource === 'real'`. Para los que no tienen dato
 * verificado (31/81 roles), se muestra un aviso explícito en vez de un
 * número — nunca se vuelve a mostrar un P/C/G fabricado. Ver cabecera de
 * js/core/nutrition.js para el modelo completo (remanente del plato
 * repartido solo entre los ingredientes sin resolver).
 *
 * Inicialización obligatoria:
 *   Llamar a initRenderRefs(refs) desde js/app.js antes de cualquier render.
 *
 * Expone (globales):
 *   initRenderRefs(refs)      – conecta las referencias DOM
 *   renderSummary(profile, total) – actualiza las 4 tarjetas de macros
 *   renderMeals(meals)            – un solo día (envuelve a renderDayPlans)
 *   renderDayPlans(days)          – N días como carrusel deslizable
 *   tomaQueToca, tomasQueSalenAbiertas, tomasEmpezarPlan, claveDeToma,
 *   tomaAbierta, renderBotonToma, tomaAlternar, alTocarToma
 *                                 – las tomas plegadas (2026-10-28): la que
 *                                   toca ahora, abierta; las demás, con su flecha
 * ─────────────────────────────────────────────────────────────────────────
 */

// Referencias al DOM — se rellenan desde app.js mediante initRenderRefs().
// Se declaran aquí como let de módulo para que renderSummary y renderMeals
// las vean sin necesidad de recibirlas como parámetros en cada llamada.
/**
 * Los nombres de comida, para pintar.
 *
 * Existen como envoltorio y no se llama a `tFood`/`tDish` directamente por
 * una razon concreta: si `js/core/i18n.js` no llegara a cargarse, estas
 * siguen existiendo y devuelven el nombre en español. Lo que se pierde es
 * la traduccion, no la pantalla -- misma idea que 7.2.
 *
 * Se usan SOLO al pintar. `item.name` y `meal.dishName` son ademas las
 * CLAVES con las que se busca el envase, el precio, el producto real y las
 * instrucciones: traducirlas antes de esas busquedas no da ningun error,
 * simplemente deja de encontrar nada.
 *
 * Y nunca sobre un nombre de `real-products.js`: eso es lo que pone en la
 * estanteria del supermercado.
 */
function nombreComida(n) {
  return (typeof tFood === "function") ? tFood(n) : n;
}
function nombrePlato(n) {
  return (typeof tDish === "function") ? tDish(n) : n;
}

/** Minúsculas y sin tildes: para decidir si dos nombres son "el mismo". */
function _nombreSinAcentos(s) {
  var t = String(s);
  if (typeof t.normalize === "function") t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return t.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * El nombre de un alimento tal y como se LEE en pantalla:
 *
 *     "Яйца / Huevos enteros"     traducción / original español
 *     "Hummus"                    si la traducción es igual, una sola vez
 *     "Huevos enteros"            en español, solo el español
 *
 * Quien compra tiene delante la estantería de un supermercado español: la
 * traducción le dice QUÉ es y el original es lo que va a buscar con los ojos.
 * Por eso se enseñan los dos. Es solo para pintar: `item.name` sigue siendo
 * la clave de búsqueda y no se toca (ver arriba).
 *
 * Los nombres de producto de Mercadona (real-products.js) no pasan por aquí:
 * ya están en español y se quedan tal cual.
 *
 * @param {string} n - el nombre en español
 * @returns {string}
 */
function nombreComidaDoble(n) {
  return _nombreDoble(n, nombreComida(n));
}

/**
 * Lo mismo para un producto del catálogo en el modo "sin cocinar"
 * (2026-10-22): "перевод / etiqueta". Sin tabla del idioma (aún no ha
 * llegado, o el idioma no tiene), solo la etiqueta.
 */
function nombreProducto(n) {
  return (typeof tProduct === "function") ? tProduct(n) : n;
}
function nombreProductoDoble(n) {
  return _nombreDoble(n, nombreProducto(n));
}

// Las marcas propias de Mercadona. Van DENTRO del nombre del producto
// («Bebida de avena Hacendado 0% azúcar»), y en 208 productos sin campo
// `brand` (medido el 2026-10-31 sobre los 2.994 del catálogo).
var MARCAS_DE_LA_CASA = ["Hacendado", "Deliplus", "Bosque Verde", "Compy"];

/**
 * «Sin tienda» (2026-10-31, Ajustes): el nombre de un producto sin su marca
 * ni las de la casa de Mercadona; con tienda, tal cual. Se quita la marca de
 * ESE producto (su `brand`) y no cualquier marca del catálogo: «Asturiana» es
 * una marca de leche y también una fabada. Sirve para el nombre traducido y
 * para el doble («перевод / etiqueta»).
 * @param {string} texto
 * @param {string} [marca]
 * @returns {string}
 */
function sinMarcaSiSinTienda(texto, marca) {
  if (typeof texto !== "string" || !(typeof modoSinTienda === "function" && modoSinTienda())) return texto;
  var limpio = texto;
  MARCAS_DE_LA_CASA.concat(marca ? [marca] : []).forEach(function (m) {
    var escapada = String(m).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    limpio = limpio.replace(new RegExp("(^|\\s)" + escapada + "(?=\\s|$|[,.;:)/])", "gi"), "$1");
  });
  limpio = limpio.replace(/\s{2,}/g, " ").replace(/\s+([,.;:)])/g, "$1").trim();
  return limpio || texto;
}

function _nombreDoble(n, traducido) {
  if (typeof n !== "string" || !n) return n;
  if (typeof traducido !== "string" || !traducido) return n;
  if (_nombreSinAcentos(traducido) === _nombreSinAcentos(n)) return n;
  return traducido + " / " + n;
}

/** Nombre de cada toma por su clave. La clave no cambia con el idioma. */
var CLAVES_DE_TOMA = (typeof MEAL_LABEL_KEYS !== "undefined") ? MEAL_LABEL_KEYS : {};

/**
 * El titulo de una tarjeta: "Desayuno — Wrap con claras".
 *
 * `meal.label` viene ya pegado del generador, y pegado no se puede
 * traducir: la primera mitad es interfaz y la segunda es el nombre de un
 * plato, y cada una va por su camino. Se recompone desde `meal.key` y
 * `meal.dishName`, que son los datos de verdad.
 *
 * Si faltara alguno se cae al `label` de siempre, en español: media
 * traduccion es mejor que una tarjeta sin titulo.
 */
function tituloDeToma(meal) {
  if (!meal) return "";
  // Menú de varias personas (2026-10-26): la toma de cada una lleva «@id» en
  // la clave y su nombre en `quien` («Desayuno — Avena · Mamá»).
  var claveToma = CLAVES_DE_TOMA[String(meal.key || "").split("@")[0]];
  if (!claveToma || !meal.dishName || typeof t !== "function") return meal.label || "";
  return t(claveToma) + " — " + nombrePlato(meal.dishName) + (meal.quien ? " · " + meal.quien : "");
}

var mealsContainer, summaryEls;

/**
 * Conecta las referencias a los nodos DOM necesarios para este módulo.
 * Debe llamarse una sola vez al inicio, antes de cualquier render.
 *
 * @param {object} refs
 * @param {HTMLElement} refs.mealsContainer  – contenedor del grid de comidas
 * @param {HTMLElement} refs.summaryEls      – objeto con referencias a las
 *                                             tarjetas de resumen de macros
 */
function initRenderRefs(refs) {
  mealsContainer = refs.mealsContainer;
  summaryEls     = refs.summaryEls;
  if (mealsContainer) mealsContainer.addEventListener("click", alTocarToma);
}

// ── Tomas plegadas (2026-10-28) ───────────────────────────────────────────
// El dueño: «все приёмы пищи, что сейчас не нужны, намного меньше… а тот,
// который сейчас по расписанию, открыт полностью». La toma que toca AHORA
// (por la hora de su horario) sale entera; las demás, solo con su cabecera
// (hora, nombre y kcal), y la flecha de la derecha las abre. Vale para el plan
// con platos y para el sin cocinar (render-no-cook.js).
//
// Lo que el usuario abre o pliega se recuerda mientras el plan en pantalla sea
// el mismo: «Cambiar» repinta todas las tarjetas y no debe volver a plegarle la
// que acababa de abrir. Un plan nuevo empieza otra vez desde la que toca.

/** Una toma sigue siendo «la de ahora» hasta 45 min después de su hora: se está comiendo. */
var TOMA_MINUTOS_DE_GRACIA = 45;
var _tomasElegidas = {};   // "normal|0|desayuno" → true (abierta) | false (plegada)
var _tomasDelPlan = {};    // "normal" | "sincocinar" → las tomas del día 1 que se pintaron

/**
 * El índice de la toma que toca ahora: la primera cuya hora aún no ha pasado
 * (o pasó hace menos de TOMA_MINUTOS_DE_GRACIA). -1 si ya pasaron todas o si
 * ninguna tiene hora.
 * @param {{timeMinutes?:number}[]} tomas
 * @param {number} ahora - minutos desde medianoche
 * @returns {number}
 */
function tomaQueToca(tomas, ahora) {
  var elegida = -1;
  var hora = Infinity;
  (tomas || []).forEach(function (t, i) {
    var m = t && t.timeMinutes;
    if (typeof m !== "number" || m + TOMA_MINUTOS_DE_GRACIA < ahora || m >= hora) return;
    elegida = i;
    hora = m;
  });
  return elegida;
}

/** La toma más temprana del día (la primera si ninguna tiene hora). */
function _primeraToma(tomas) {
  var elegida = 0;
  var hora = Infinity;
  (tomas || []).forEach(function (t, i) {
    if (t && typeof t.timeMinutes === "number" && t.timeMinutes < hora) { elegida = i; hora = t.timeMinutes; }
  });
  return elegida;
}

/**
 * Qué toma sale abierta en cada día: en el día 1 (hoy), la que toca ahora; si
 * hoy ya pasaron todas, la primera del día 2 (con un solo día, la primera de
 * hoy, que es la siguiente). Los demás días, plegados enteros: son de mañana.
 * Sin horario (un plan viejo, o falló su cálculo), todas abiertas, como antes.
 * @param {object[]} dias - días del plan, con sus tomas en `campo`
 * @param {number} ahora - minutos desde medianoche
 * @param {string} campo - "meals" (con platos) o "slots" (sin cocinar)
 * @returns {number[]|null} el índice abierto de cada día (-1 = ninguno), o null = todas
 */
function tomasQueSalenAbiertas(dias, ahora, campo) {
  var lista = Array.isArray(dias) ? dias : [];
  var hoy = (lista[0] && lista[0][campo]) || [];
  if (!hoy.some(function (t) { return t && typeof t.timeMinutes === "number"; })) return null;
  var abiertas = lista.map(function () { return -1; });
  var i = tomaQueToca(hoy, ahora);
  if (i !== -1) {
    abiertas[0] = i;
  } else {
    var dia = lista.length > 1 ? 1 : 0;
    abiertas[dia] = _primeraToma(lista[dia][campo]);
  }
  return abiertas;
}

/**
 * Empieza la cuenta de un plan: si las tomas del día 1 no son las que se
 * pintaron la última vez (otro plan), se olvida lo que el usuario abrió.
 * «Cambiar» y «No me gusta» cambian tomas DENTRO del mismo array, así que lo
 * abierto se conserva; generar otro plan crea arrays nuevos.
 * @param {string} plan - "normal" | "sincocinar"
 * @param {object[]} tomasDelDia1
 */
function tomasEmpezarPlan(plan, tomasDelDia1) {
  if (_tomasDelPlan[plan] === tomasDelDia1) return;
  _tomasDelPlan[plan] = tomasDelDia1;
  Object.keys(_tomasElegidas).forEach(function (k) {
    if (k.indexOf(plan + "|") === 0) delete _tomasElegidas[k];
  });
}

/** La clave con que se recuerda una toma: plan, día y clave de la toma. */
function claveDeToma(plan, dia, clave) {
  return plan + "|" + (Number(dia) || 0) + "|" + (clave || "");
}

/** ¿Sale abierta? Lo que eligió el usuario, y si no eligió nada, `porDefecto`. */
function tomaAbierta(claveToma, porDefecto) {
  return Object.prototype.hasOwnProperty.call(_tomasElegidas, claveToma) ? _tomasElegidas[claveToma] : !!porDefecto;
}

/**
 * La flecha de la derecha de una toma. `titulo` va en su nombre accesible
 * («Развернуть: Завтрак — Тосты…»), y el cuerpo que abre lleva el id `cuerpo`.
 * @returns {string} HTML
 */
function renderBotonToma(abierta, titulo, cuerpo) {
  return '<button type="button" class="meal-toggle" data-action="toggle-meal"' +
    ' aria-expanded="' + (abierta ? "true" : "false") + '" aria-controls="' + escapeHtml(cuerpo) + '"' +
    ' data-toma="' + escapeHtml(titulo) + '"' +
    ' aria-label="' + escapeHtml(tFormat(abierta ? "ui.toma_plegar" : "ui.toma_abrir", { toma: titulo })) + '">' +
    '<svg width="18" height="18" aria-hidden="true" focusable="false"><use href="#icon-chevron"></use></svg></button>';
}

/** Abre (true) o pliega (false) la tarjeta de una toma y lo recuerda. */
function tomaAlternar(tarjeta, abrir) {
  if (!tarjeta) return;
  tarjeta.classList.toggle("is-plegada", !abrir);
  var boton = tarjeta.querySelector('button[data-action="toggle-meal"]');
  if (boton) {
    boton.setAttribute("aria-expanded", abrir ? "true" : "false");
    boton.setAttribute("aria-label", tFormat(abrir ? "ui.toma_plegar" : "ui.toma_abrir", { toma: boton.getAttribute("data-toma") || "" }));
  }
  var clave = tarjeta.getAttribute("data-toma-clave");
  if (clave) _tomasElegidas[clave] = !!abrir;
}

/**
 * Un toque en la flecha abre o pliega; en la cabecera de una toma plegada (fuera
 * de sus botones), la abre: es lo que se espera de una fila así. Lo usan el plan
 * con platos y el sin cocinar.
 */
function alTocarToma(ev) {
  var boton = ev.target.closest('button[data-action="toggle-meal"]');
  var tarjeta = null;
  if (boton) {
    tarjeta = boton.closest(".meal-card, .nocook-slot");
  } else {
    var cabeza = ev.target.closest(".meal-card.is-plegada > .meal-head, .nocook-slot.is-plegada > .nocook-slot__head");
    if (!cabeza || ev.target.closest("button, a, input, select, summary")) return;
    tarjeta = cabeza.parentNode;
  }
  if (tarjeta) tomaAlternar(tarjeta, tarjeta.classList.contains("is-plegada"));
}

// ── Resumen de macros ─────────────────────────────────────────────────────

/**
 * Actualiza las 4 tarjetas del resumen de macros (objetivo vs. plan real).
 *
 * @param {object} profile  – salida de calculateProfile()
 * @param {object} total    – salida de sumMeals() (totales del plan generado)
 */
function renderSummary(profile, total) {
  // Las cuatro CIFRAS grandes llevan la unidad en un <span class="u"> pegado
  // detrás del número (fmtUnitHtml), para que el tema pueda hacerla más
  // pequeña; por eso son innerHTML y no textContent. Todo lo que entra va
  // escapado dentro de fmtUnitHtml. Las líneas pequeñas de debajo ("Plan
  // real: 3201 kcal") son una frase y siguen siendo texto.
  summaryEls.calories.innerHTML      = fmtUnitHtml(round0(profile.calories), "kcal");
  summaryEls.caloriesSub.textContent = t("ui.plan_real") + " " + fmtUnit(round0(total.kcal), "kcal");

  summaryEls.protein.innerHTML      = fmtUnitHtml(round0(profile.protein), "g");
  summaryEls.proteinSub.textContent = t("ui.plan_real") + " " + fmtUnit(round0(total.protein), "g");

  summaryEls.carbs.innerHTML      = fmtUnitHtml(round0(profile.carbs), "g");
  summaryEls.carbsSub.textContent = t("ui.plan_real") + " " + fmtUnit(round0(total.carbs), "g");

  summaryEls.fats.innerHTML      = fmtUnitHtml(round0(profile.fats), "g");
  summaryEls.fatsSub.textContent = t("ui.plan_real") + " " + fmtUnit(round0(total.fat), "g");

  // Ya no dicen «Esperando cálculo»: con su `data-i18n` puesto,
  // applyI18nToDom (al cargar la página y al cambiar de idioma) les devolvía
  // ese texto con el plan delante, y se veía «Ждём расчёта» debajo de las
  // cuatro cifras (2026-11-07). clearOutput (app.js) se lo vuelve a poner.
  [summaryEls.caloriesSub, summaryEls.proteinSub, summaryEls.carbsSub, summaryEls.fatsSub].forEach(function (el) {
    if (el && typeof el.removeAttribute === "function") el.removeAttribute("data-i18n");
  });
}

// ── Tarjetas de comidas ───────────────────────────────────────────────────

/**
 * Construye el HTML completo del grid de comidas y lo inserta en el DOM.
 * Cada toma genera una tarjeta con: nombre del plato, lista de ingredientes
 * con macros, y un footer con los totales de la toma.
 *
 * @param {object[]} meals  – array de objetos meal (salida de generateDietPlan)
 */
function renderMeals(meals, despensa) {
  renderDayPlans([{ meals: meals }], despensa);
}

/**
 * Pinta N días como diapositivas de un carrusel. Cada día es un plan
 * DISTINTO (el generador se llama una vez por día), no el mismo
 * multiplicado -- medido: 7 días dan 31 platos distintos de 35 huecos.
 *
 * Con un solo día se pinta una diapositiva sin cabecera ni puntos, así que
 * la vista de siempre no cambia. Las tarjetas llevan `data-day` para que el
 * botón "Cambiar" sepa a qué día pertenece la toma que re-tira.
 *
 * @param {{meals:object[]}[]} days
 * @param {object} [despensa] - despensaDelPlan del plan en pantalla, para la
 *   pista «Если не наелись…» de cada día (2026-10-27); sin ella, no sale
 */
function renderDayPlans(days, despensa) {
  if (!mealsContainer) return;
  var list = Array.isArray(days) ? days : [];
  var multi = list.length > 1;

  mealsContainer.classList.toggle("days-carousel__track--multi", multi);

  // La que toca ahora, abierta; las demás, plegadas (ver «Tomas plegadas»).
  var ahora = new Date();
  var abiertas = tomasQueSalenAbiertas(list, ahora.getHours() * 60 + ahora.getMinutes(), "meals");
  tomasEmpezarPlan("normal", list.length ? list[0].meals : null);

  mealsContainer.innerHTML = list.map(function (day, index) {
    var cards = (day.meals || []).map(function (meal, m) {
      var abierta = tomaAbierta(claveDeToma("normal", index, meal.key), !abiertas || abiertas[index] === m);
      return renderMealCard(meal, getMealTotals(meal), index, abierta);
    }).join("");

    var head = multi ? renderDaySlideHead(index, list.length) : "";

    return '<section class="day-slide" data-day="' + index + '">' + head + _sobrasDelDiaHtml(despensa, index) +
      '<div class="meals-grid">' + cards + "</div></section>";
  }).join("");
}

// ── «Если не наелись…» en el plan con platos (2026-10-27) ───────────────
// Lo que sobra de la compra y se come TAL CUAL: es lo único que tiene
// sentido proponer si te quedas con hambre. El arroz, la pasta, la carne o
// el aceite que sobran se quedan en la despensa para otro plan. Lo que se
// unta, solo si también sobra algo donde untarlo.
var PLAN_SOBRAS_DE_PICAR = ["Yogur griego ligero", "Skyr natural", "Queso fresco batido 0%", "Requesón",
  "Leche semidesnatada", "Plátano", "Manzana", "Naranja", "Kiwi", "Fresas", "Piña", "Almendras", "Nueces",
  "Cacahuetes", "Pan integral", "Pan blanco", "Pan de molde integral", "Pan de centeno", "Tortitas de arroz",
  "Tortillas de trigo", "Granola", "Copos de maíz", "Queso light", "Mozzarella light", "Jamón cocido extra",
  "Jamón serrano", "Pavo loncheado", "Atún al natural", "Sardinas en lata", "Caballa en lata", "Gamba cocida",
  "Langostino cocido", "Tomate", "Pepino", "Zanahoria", "Aguacate", "Maíz dulce", "Hummus",
  "Mantequilla de cacahuete", "Mermelada light", "Miel"];
var PLAN_SOBRAS_PARA_UNTAR = ["Hummus", "Mantequilla de cacahuete", "Mermelada light", "Miel"];
var PLAN_SOBRAS_BASES = ["Pan integral", "Pan blanco", "Pan de molde integral", "Pan de centeno",
  "Tortitas de arroz", "Tortillas de trigo"];
// Una pista, no un inventario: los que más llenan, y del resto cuántos son.
var PLAN_SOBRAS_EN_LA_PISTA = 4;

/**
 * La pista de un día: lo que sobra de la compra (los `lotes` de
 * despensaDelPlan), se come tal cual y se puede comer ese día
 * (loteDelPlanSirve). "" si no hay nada.
 * @param {object} [despensa]
 * @param {number} d
 * @returns {string}
 */
function _sobrasDelDiaHtml(despensa, d) {
  if (!despensa || !despensa.lotes || !despensa.lotes.length) return "";
  if (typeof loteDelPlanSirve !== "function" || typeof normalizeIngredientKey !== "function") return "";
  var picar = PLAN_SOBRAS_DE_PICAR.map(normalizeIngredientKey);
  var untar = PLAN_SOBRAS_PARA_UNTAR.map(normalizeIngredientKey);
  var bases = PLAN_SOBRAS_BASES.map(normalizeIngredientKey);
  var hoy = despensa.lotes.filter(function (l) {
    return picar.indexOf(l.key) !== -1 && loteDelPlanSirve(l, d, despensa.inicio);
  });
  var hayBase = hoy.some(function (l) { return bases.indexOf(l.key) !== -1; });
  hoy = hoy.filter(function (l) { return untar.indexOf(l.key) === -1 || hayBase; });
  if (!hoy.length) return "";

  function kcalQueSobra(l) {
    var n = (typeof resolveIngredientNutrition === "function") ? resolveIngredientNutrition(l.name) : null;
    return l.grams * ((n && n.resolved && n.kcal) || 0) / 100;
  }
  hoy.sort(function (a, b) { return kcalQueSobra(b) - kcalQueSobra(a); });
  var resto = hoy.length - PLAN_SOBRAS_EN_LA_PISTA;
  var lista = hoy.slice(0, PLAN_SOBRAS_EN_LA_PISTA).map(function (l) {
    // Piezas o envases enteros si es lo que hay ("3 yogures", "1 brick"); si
    // no, gramos (cantidadDeDespensa, render-pantry.js).
    var cuanto = (typeof cantidadDeDespensa === "function") ? cantidadDeDespensa(l.grams, l.name) : null;
    return escapeHtml(nombreComida(l.name)) + " — " + escapeHtml(cuanto || fmtUnit(round0(l.grams), "g"));
  }).join("; ") + (0 < resto ? " " + escapeHtml(tFormat("ui.sobras_y_mas", { n: resto })) : "");
  return '<p class="nocook-disclaimer plan-sobras">' + tFormat("html.si_no_te_llenas", { lista: lista }) + "</p>";
}

/**
 * La cabecera «Día 2 de 3» de una diapositiva del carrusel. La comparten el
 * plan normal y el sin cocinar (js/ui/render-no-cook.js, 2026-10-21).
 * @param {number} index - 0 es el día 1
 * @param {number} total
 * @returns {string}
 */
function renderDaySlideHead(index, total) {
  return '<div class="day-slide__head"><span class="day-slide__n">' + escapeHtml(t("ui.dia")) + " " + (index + 1) +
    '</span><span class="day-slide__of">' + escapeHtml(t("ui.de_contador")) + " " + total + "</span></div>";
}

/**
 * Genera el HTML de una tarjeta individual de toma.
 * @param {object} meal
 * @param {object} total  – { kcal, protein, carbs, fat, cost }
 * @returns {string}
 */
/**
 * IDs del catálogo que Mercadona ya no sirve: su ficha da 404 (comprobado el
 * 2026-10-17). Se enlazan por búsqueda de nombre en vez de a una página muerta.
 * Revisar al actualizar js/data/real-products.js.
 */
var MERCADONA_IDS_RETIRADOS = { "69245": true, "69275": true };

/**
 * URL de la ficha de un producto en la tienda online de Mercadona, para
 * ver su FOTO y reconocerlo en el súper. Los `id` del catálogo son
 * numéricos (a veces con un sufijo de variante ".1"/".2" que la web
 * ignora); si por lo que sea no lo son, cae en una búsqueda por nombre.
 * @param {{id?:(string|number), name?:string, brand?:string}} product
 * @returns {string}
 */
function mercadonaProductUrl(product) {
  var id = product && product.id != null ? String(product.id) : "";
  var base = id.replace(/\.\d+$/, "");
  if (/^\d+$/.test(base) && !MERCADONA_IDS_RETIRADOS[base]) return "https://tienda.mercadona.es/product/" + base;
  var q = ((product && product.name) || "") + " " + ((product && product.brand) || "");
  return "https://tienda.mercadona.es/search-results?query=" + encodeURIComponent(q.trim());
}

/**
 * El euro de los totales de la compra: «≈€» con «Sin tienda» (2026-10-31),
 * donde los precios son orientativos, y «€» si no. Es HTML.
 * @returns {string}
 */
function euroHtml() {
  return (typeof modoSinTienda === "function" && modoSinTienda()) ? "&asymp;&euro;" : "&euro;";
}

/**
 * Botón pequeño y APARTE (no un enlace en el nombre) que abre esa ficha en
 * una pestaña nueva. Es un `<a>` normal: no necesita JS ni handler, y la
 * app sigue siendo offline -- solo navega cuando lo pulsas tú.
 * @param {object} product
 * @returns {string}
 */
function renderProductFindBtn(product) {
  // Con «Sin tienda» lo esconde el CSS (html.sin-tienda), y así cambiar el
  // modo en Ajustes no obliga a repintar para quitarlo.
  if (!product) return "";
  var name = (product.name || t("ui.producto"));
  return '<a class="product-find-btn" target="_blank" rel="noopener noreferrer"' +
    ' href="' + escapeHtml(mercadonaProductUrl(product)) + '"' +
    ' title="' + escapeHtml(t("ui.ver_la_foto_y_la_ficha_en_mercadona")) + '"' +
    ' aria-label="' + escapeHtml(t("ui.ver_en_mercadona").replace("{producto}", name)) + '">' +
    '<svg width="16" height="16" aria-hidden="true"><use href="#icon-camera"></use></svg></a>';
}

// Nivel de confianza del emparejamiento. El pipeline los escribe en inglés
// (`confidence_tier()` en PythonProject) porque son identificadores, pero al
// usuario no se le enseña un identificador: cada uno apunta a su clave de
// traducción ("muy baja" / "very low" / "очень низкая").
var NUTRITION_CONFIDENCE_KEYS = {
  high: "ui.confianza_alta",
  medium: "ui.confianza_media",
  low: "ui.confianza_baja",
  very_low: "ui.confianza_muy_baja"
};

/**
 * El nivel de confianza en el idioma de ahora, o null si no se conoce.
 * Es una función y no una tabla de textos por lo mismo que etiquetaDeEquipo:
 * el idioma se puede cambiar sin recargar.
 * @param {string} nivel - "high" | "medium" | "low" | "very_low"
 * @returns {string|null}
 */
function etiquetaDeConfianza(nivel) {
  var clave = NUTRITION_CONFIDENCE_KEYS[nivel];
  return clave ? t(clave) : null;
}

/**
 * Marca de "esto es una aproximación sin revisar" para la nutrición de un
 * producto del catálogo.
 *
 * Qué marca y qué NO (2026-09-03). Solo marca `needsReview`, es decir, lo
 * que el pipeline sabe que emparejó por NOMBRE sin confirmar. No marca:
 * lo emparejado por EAN (el código de barras identifica el producto
 * exacto), ni los "legacy" que ya traían nutrición de antes de que
 * existiera `nutritionSource` — de esos no sabemos su procedencia, y
 * marcarlos como dudosos afirmaría algo que tampoco consta. El silencio
 * aquí significa "no consta que sea una conjetura", nunca "verificado".
 *
 * Por qué hace falta: el emparejamiento por nombre falla de formas que
 * parecen perfectamente razonables. "Dorada sin limpiar" (el pescado)
 * emparejó con "Dorada sin, con limón" (una cerveza sin alcohol) y se
 * quedó con 31 kcal y 0,2 g de proteína, con Atwater cuadrando. El plan
 * no puede presentar eso con la misma cara que un dato real.
 *
 * @param {{needsReview?:boolean, nutritionConfidence?:string, kcal?:number}} product
 * @returns {string} HTML, o "" si no hay nada que advertir
 */
function renderNutritionTrustBadge(product) {
  if (!product || !product.needsReview) return "";
  // Sin kcal no se muestra ninguna cifra, así que no hay nada de lo que
  // desconfiar: la fila ya dice "sin datos" por su cuenta.
  if (typeof product.kcal !== "number" || !isFinite(product.kcal) || product.kcal <= 0) return "";

  var nivel = etiquetaDeConfianza(product.nutritionConfidence);
  var title = t("ui.nutricion_estimada_por_el_nombre")
    + (nivel ? " (" + t("ui.confianza") + " " + nivel + ")" : "")
    + t("ui.puede_no_corresponder_a_este_producto");

  return '<span class="nutrition-approx" title="' + escapeHtml(title) + '">'
    + escapeHtml(t("ui.sin_verificar_tilde")) + '</span>';
}

/**
 * @param {object} meal
 * @param {object} total
 * @param {number} [dayIndex]
 * @param {boolean} [abierta] - false la pinta plegada (solo la cabecera); sin
 *   decir nada, abierta, como siempre
 */
function renderMealCard(meal, total, dayIndex, abierta) {
  // data-meal-key habilita el salto desde la franja de horario (ver
  // js/ui/render-schedule.js, scrollToMealCard) hasta esta tarjeta.
  var timeBadge = typeof renderMealTimeBadge === "function" ? renderMealTimeBadge(meal) : "";
  var cookNote  = typeof renderMealCookNote  === "function" ? renderMealCookNote(meal)  : "";
  var storeId = meal.store || (typeof DEFAULT_STORE_ID !== "undefined" ? DEFAULT_STORE_ID : "mercadona");
  var abiertaYa = abierta !== false;
  var titulo = tituloDeToma(meal);
  var cuerpo = "toma-n-" + (dayIndex || 0) + "-" + (meal.key || "");

  return (
    '<div class="meal-card' + (abiertaYa ? "" : " is-plegada") + '" data-meal-key="' + escapeHtml(meal.key || "") + '"' +
      ' data-toma-clave="' + escapeHtml(claveDeToma("normal", dayIndex, meal.key)) + '">' +
      '<div class="meal-head">' +
        '<div class="meal-head__title">' +
          timeBadge +
          '<h3>' + escapeHtml(titulo) + '</h3>' +
        '</div>' +
        '<div class="meal-head__right">' +
          '<button type="button" class="meal-swap-btn" data-action="swap-plan-meal"' +
            ' data-meal-key="' + escapeHtml(meal.key || "") + '"' +
            ' data-day="' + (dayIndex || 0) + '"' +
            ' title="' + escapeHtml(t("ui.cambiar_solo_esta_toma_por_otra")) + '">&#8635; ' +
            escapeHtml(t("ui.cambiar")) + '</button>' +
          '<div class="meal-kcal">' + fmtUnitHtml(round0(total.kcal), "kcal") + '</div>' +
          renderBotonToma(abiertaYa, titulo, cuerpo) +
        '</div>' +
      '</div>' +
      '<div class="meal-body" id="' + escapeHtml(cuerpo) + '">' +
        cookNote +
        '<div class="meal-items">' +
          meal.items.map(function (item) { return renderFoodRow(item, storeId); }).join("") +
        '</div>' +
        renderMealFooter(total, meal.prep) +
        renderCookingSteps(meal) +
      '</div>' +
    '</div>'
  );
}

/**
 * Pasos de elaboración, plegados dentro de un <details>.
 *
 * ── Por qué plegado y DEBAJO del footer ─────────────────────────────────
 * La tarjeta ya es densa (ingredientes, precios, macros por fila, footer
 * con el total). Siete pasos de texto desplegados por defecto empujarían
 * los macros fuera de la pantalla en móvil, y los macros son la razón por
 * la que existe esta app. Plegado: quien ya sabe cocinar no ve nada nuevo;
 * quien no sabe, lo abre. Nativo `<details>`, sin JS, así que funciona
 * igual con el teclado y con lector de pantalla.
 *
 * ── Por qué puede devolver cadena vacía ─────────────────────────────────
 * Durante el piloto solo 18 de 334 platos tienen instrucciones. Un plato
 * sin ellas se renderiza EXACTAMENTE como antes, sin hueco ni
 * desplegable vacío.
 *
 * @param {object} meal
 * @returns {string} HTML, o "" si el plato no tiene instrucciones
 */
function renderCookingSteps(meal) {
  if (typeof getDishInstructions !== "function") return "";

  var nombre = meal && meal.dishName;
  var info = getDishInstructions(nombre);
  if (!info) return "";

  var difficultyLabel = { 1: t("ui.facil"), 2: t("ui.medio"), 3: t("ui.avanzado") }[info.difficulty] || "";

  // "ninguno" se muestra como una afirmación útil, no como una carencia:
  // es la respuesta directa a "no tengo el equipo".
  var equipment = Array.isArray(info.equipment) ? info.equipment : [];
  // OJO con el nombre: esta variable local se llamaba igual que la funcion
  // que traduce los nombres de equipo, y dentro de su propia asignacion la
  // variable gana a la funcion -- `equipmentLabel(e)` llamaba a un
  // `undefined`. No fallaba ningun test: los tests no pintan.
  var equipmentLabel = (equipment.length === 1 && equipment[0] === "ninguno")
    ? t("ui.sin_cacharros")
    : equipment.filter(function (e) { return e !== "ninguno"; })
        .map(function (e) { return etiquetaDeEquipo(e); })
        .join(" · ");

  // Los PASOS no van en el plan: el desplegable sale cerrado y vacío, y se
  // rellena la primera vez que se abre (rellenarPasosReceta). Así pintar el
  // plan no descarga el texto de cientos de recetas que casi nadie abre.
  return (
    '<details class="meal-steps" data-receta="' + escapeHtml(nombre) + '">' +
      '<summary class="meal-steps__summary">' +
        '<span class="meal-steps__toggle">' + escapeHtml(t("ui.como_se_hace")) + '</span>' +
        (difficultyLabel
          ? '<span class="meal-steps__badge meal-steps__badge--d' + info.difficulty + '">' +
              escapeHtml(difficultyLabel) + '</span>'
          : "") +
      '</summary>' +
      (equipmentLabel
        ? '<p class="meal-steps__equipment">' + escapeHtml(equipmentLabel) + '</p>'
        : "") +
      '<ol class="meal-steps__list" data-estado="pendiente"></ol>' +
    '</details>'
  );
}

/**
 * Rellena la lista de pasos de un desplegable la primera vez que se abre, o
 * otra vez si el idioma cambió desde la última vez. Mientras carga, muestra un
 * aviso. Si la carga falla, deja un aviso y lo vuelve a intentar al abrirlo.
 * @param {HTMLElement} desplegable - el <details class="meal-steps">
 */
function rellenarPasosReceta(desplegable) {
  var lista = desplegable.querySelector(".meal-steps__list");
  if (!lista) return;
  var idioma = getLang();
  var estado = lista.getAttribute("data-estado");
  if (estado === "cargando") return;
  if (estado === "lleno" && lista.getAttribute("data-idioma") === idioma) return;

  var nombre = desplegable.getAttribute("data-receta");
  lista.setAttribute("data-estado", "cargando");
  lista.style.listStyle = "none";
  lista.innerHTML = "<li>" + escapeHtml(t("ui.cargando_pasos")) + "</li>";

  recetaCargar(idioma).then(function () {
    var pasos = recetaPasos(nombre);
    if (!pasos) throw new Error("la receta no tiene pasos: " + nombre);
    lista.style.listStyle = "";
    lista.innerHTML = pasos.map(function (paso) {
      return "<li>" + escapeHtml(tStep(paso, idioma)) + "</li>";
    }).join("");
    lista.setAttribute("data-estado", "lleno");
    lista.setAttribute("data-idioma", idioma);
  })["catch"](function (err) {
    console.error("[render:pasos] no se pudieron cargar los pasos de la receta:", err);
    lista.style.listStyle = "none";
    lista.setAttribute("data-estado", "error");
    lista.innerHTML = "<li>" + escapeHtml(t("ui.pasos_no_disponibles")) + "</li>";
  });
}

// Un <details> no hace burbujear su evento "toggle": se escucha en captura.
if (typeof document !== "undefined" && document.addEventListener) {
  document.addEventListener("toggle", function (ev) {
    var d = ev.target;
    if (d && d.classList && d.classList.contains("meal-steps") && d.open) rellenarPasosReceta(d);
  }, true);
}
/**
 * Etiquetas legibles del vocabulario cerrado de equipo.
 *
 * Es una FUNCION y no un objeto porque el idioma se puede cambiar sin
 * recargar: un objeto se congelaria con el idioma que hubiera al cargar el
 * fichero, y a partir de ahi el resto de la pantalla cambiaria y esto no.
 */
function etiquetaDeEquipo(clave) {
  var claves = {
    tostadora: "ui.tostadora",
    microondas: "ui.microondas",
    sarten: "ui.sarten",
    olla: "ui.olla_o_cazo",
    horno: "ui.horno",
    batidora: "ui.batidora"
  };
  if (!claves[clave] || typeof t !== "function") return clave;
  return t(claves[clave]);
}

/**
 * Genera el HTML de una fila de ingrediente dentro de una tarjeta. Muestra,
 * por separado, cuánto se CONSUME (usageCost, item.cost) y cuánto cuesta
 * REALMENTE comprar lo necesario (purchaseCost, vía resolvePurchaseCost —
 * ya son los paquetes/unidades enteros que hacen falta para `item.grams`,
 * nunca el precio de un solo envase suelto) — ver cabecera del archivo.
 *
 * **Proteína/carbos/grasas por ingrediente (reintroducido 2026-08-13d,
 * ahora con datos reales)**: se habían quitado en la sesión anterior
 * porque eran un reparto del total del PLATO por cuota de gramos, no la
 * composición real del ingrediente (bug real: "Plátano" mostrando 11.5g
 * de proteína heredada del cacahuete de su mismo plato). Ahora
 * `item.nutritionSource` (`computeDishIngredientNutrition`,
 * js/core/nutrition.js) distingue los dos casos:
 *   - `'real'` — dato verificado por ingrediente (50/81 roles) — se
 *     muestra el desglose P/C/G normalmente, con una insignia "real" que
 *     lo distingue de una estimación.
 *   - `'estimated'` — sin dato verificado (31/81 roles) — el número
 *     interno sigue existiendo (es el remanente del plato, usado para que
 *     el TOTAL de la comida/día siga siendo correcto, ver
 *     getMealTotals/renderMealFooter) pero NO se muestra como si fuera un
 *     hecho verificado de ESE ingrediente — se muestra un aviso explícito
 *     en su lugar ("nutrition unavailable", pedido explícito del
 *     usuario: mejor eso que un número con apariencia de precisión que no
 *     tiene). kcal SÍ se muestra siempre (mismo criterio que la sesión
 *     anterior: es el macro menos propenso a parecer "imposible" a
 *     simple vista, y summa igual de bien).
 *
 * @param {object} item     – { name, grams, protein, carbs, fat, kcal, cost, nutritionSource }
 * @param {string} [storeId] – tienda activa del plan (meal.store)
 * @returns {string}
 */
function renderFoodRow(item, storeId) {
  var info = lookupPackagingInfo(item.name, storeId);
  var realMatch = lookupRealMatch(item.name, storeId);
  var purchase = (typeof resolvePurchaseCost === "function")
    ? resolvePurchaseCost(item.name, item.grams, storeId || (typeof DEFAULT_STORE_ID !== "undefined" ? DEFAULT_STORE_ID : "mercadona"))
    : null;
  var hasRealMacros = item.nutritionSource === "real";

  return (
    '<div class="food-row">' +
      '<div class="food-main">' +
        // OJO: se traduce AQUI, al pintar, y nunca antes. `item.name` es la
        // clave con la que se busca el envase, el precio y el producto real
        // (las tres lineas de arriba): traducirlo antes las rompe todas y
        // no falla nada, simplemente deja de encontrar.
        '<div class="food-name">' + escapeHtml(nombreComidaDoble(item.name)) +
          // Lo que se ha puesto al lado del plato para completar la toma
          // (anadirGuarniciones, plan-generator.js, 2026-11-06): se dice, para
          // que no parezca un ingrediente de la receta.
          (item.guarnicion
            ? ' <span class="food-macro__badge food-row__extra">' +
              escapeHtml(t(item.guarnicion === "postre" ? "ui.toma_de_postre" : "ui.toma_acompanamiento")) + '</span>'
            : '') +
        '</div>' +
        '<div class="food-meta">' +
          formatQuantityPhrase(item.grams, info, item.name, storeId, item.papel) +
          // Arroz, pasta, cuscús y quinoa van en gramos COCIDOS, y la receta
          // dice que se pesen en seco: aquí va lo que pesa del paquete.
          formatDryWeight(item.name, item.grams) +
          (hasRealMacros
            // Las letras pasan por t(): "P / C / G" son iniciales españolas
            // (en inglés la grasa es F, en ruso es Б / У / Ж) y estaban
            // escritas aquí a pelo, en todas las filas de ingrediente.
            ? ' &mdash; ' + escapeHtml(t("ui.abrev_proteina")) + ' ' + escapeHtml(fmtUnit(round1(item.protein), "g")) + ' / ' +
              escapeHtml(t("ui.abrev_carbos")) + ' ' + escapeHtml(fmtUnit(round1(item.carbs), "g")) + ' / ' +
              escapeHtml(t("ui.abrev_grasas")) + ' ' + escapeHtml(fmtUnit(round1(item.fat), "g")) +
              // "real" no dice nada por sí solo, y su explicación estaba en
              // un `title`: en un móvil no hay puntero con el que sacarla.
              // Una palabra que se explica sola vale más que un texto
              // emergente que ahí no existe.
              ' <span class="food-macro__badge" title="' + escapeHtml(t("ui.nutricion_verificada_por_ingrediente")) + '">' +
              escapeHtml(t("ui.verificado")) + '</span>'
            : ' <span class="food-macro__unavailable">' + escapeHtml(t("ui.macros_por_ingrediente_no_verificados")) + '</span>') +
        '</div>' +
        formatPurchaseLine(info, realMatch, purchase, item.name, storeId) +
        renderBotonNoMeGusta(item.name, nombreComidaDoble(item.name)) +
      '</div>' +
      '<div class="food-right">' +
        '<div>' + fmtUnitHtml(round0(item.kcal), "kcal") + '</div>' +
        '<div class="food-cost food-cost--usage">&euro;' +
          fmtEuros(typeof usoNoMayorQueLaCompra === "function" ? usoNoMayorQueLaCompra(item.cost, purchase) : item.cost) +
          '<span class="food-cost__tag">' + escapeHtml(t("ui.consumo_etiqueta")) + '</span></div>' +
        (purchase && purchase.hasFixedPackage
          ? '<div class="food-cost food-cost--package">&euro;' + fmtEuros(purchase.purchaseCost) + '<span class="food-cost__tag">' +
            (purchase.packagesToBuy > 1 ? purchase.packagesToBuy + '&times; ' : '') + escapeHtml(fmtUnitJunto(round0(purchase.packageSizeG), "g")) + ' ' +
            escapeHtml(t("ui.paquete_etiqueta")) + '</span></div>'
          : '') +
      '</div>' +
    '</div>'
  );
}

/**
 * «No me gusta» (2026-10-22): quita ese ingrediente del plan, lo añade a
 * «Alimentos que no te gustan» y re-elige las comidas que lo llevan (lo hace
 * js/app.js, handleQuitarIngrediente). `nombre` es la clave española; lo que
 * se lee, el nombre traducido. Lo usan las tarjetas y la lista de la compra.
 * @param {string} nombre
 * @param {string} [leido]
 * @returns {string}
 */
function renderBotonNoMeGusta(nombre, leido) {
  return '<button type="button" class="no-me-gusta-btn" data-action="quitar-ingrediente" data-nombre="' + escapeHtml(nombre) + '"' +
    ' aria-label="' + escapeHtml(tFormat("ui.no_me_gusta_aria", { nombre: leido || nombre })) + '">' +
    escapeHtml(t("ui.no_me_gusta")) + '</button>';
}

/**
 * Busca cómo se compra/mide un ingrediente (js/data/packaging.js).
 * Devuelve null si el archivo no está cargado o el ingrediente no está
 * en la tabla — en ambos casos renderFoodRow cae de vuelta a gramos.
 * @param {string} name
 * @returns {object|null}
 */
function lookupPackagingInfo(name, storeId) {
  if (typeof packagingCatalogFor !== "function" || typeof normalizeIngredientKey !== "function") {
    return null;
  }
  return packagingCatalogFor(storeId).packages[normalizeIngredientKey(name)] || null;
}

/**
 * Busca un producto real verificado por EAN para este ingrediente
 * (js/data/real-ingredient-matches.js) — solo ~12 de los 65 tienen uno,
 * curado a mano tras descartar matches de texto incorrectos (ver ese
 * archivo). Devuelve null si no está cargado o no hay match.
 * @param {string} name
 * @returns {object|null}
 */
function lookupRealMatch(name, storeId) {
  if (typeof realMatchesFor !== "function" || typeof normalizeIngredientKey !== "function") {
    return null;
  }
  return realMatchesFor(storeId).matches[normalizeIngredientKey(name)] || null;
}

/**
 * Redondea a incrementos de 0.5 y da un piso de 0.5 (nunca "0 cucharadas").
 * @param {number} value
 * @returns {number}
 */
function roundToHalf(value) {
  return Math.max(0.5, Math.round(value * 2) / 2);
}

/**
 * Formatea un número que ya viene en incrementos de 0.5 como fracción
 * legible en español: 0.5 → "1/2", 1 → "1", 1.5 → "1 y 1/2", etc.
 * @param {number} value
 * @returns {string}
 */
function formatHalfFraction(value) {
  var whole = Math.floor(value);
  var hasHalf = value - whole > 0;
  if (!hasHalf) return String(whole);
  if (whole === 0) return "1/2";
  return whole + conectorDeFraccion() + "1/2";
}

/**
 * Lo que va entre la parte entera y la fracción: " y " en español,
 * " " en inglés ("1 1/2 cups", nunca "1 and 1/2 cups").
 *
 * Era una cadena escrita a pelo aquí dentro, y se vio en pantalla: el
 * inglés decía "1 y 1/2 cups". Es el fallo de siempre -- una palabra
 * española en el código no da ningún error, solo sale mal (ROADMAP P1).
 *
 * @returns {string}
 */
function conectorDeFraccion() {
  if (typeof t !== "function") return " y ";
  var s = t("ui.fraccion_conector");
  // `t()` devuelve la CLAVE cuando no hay traducción, para que se vea. Aquí
  // eso pondría "ui.fraccion_conector" en medio de la cantidad, así que se
  // comprueba.
  return (s && s.indexOf("ui.") !== 0) ? s : " y ";
}

/**
 * Añade "s" para plural — válido para todas las palabras de packaging.js
 * (todas terminan en vocal: huevo, plátano, cucharada...).
 * @param {string} word
 * @param {number} count
 * @returns {string}
 */
function pluralize(word, count) {
  // "1/2" es singular en español ("1/2 pepino", no "1/2 pepinos") — solo
  // se pluraliza a partir de más de 1 unidad entera.
  return count > 1 ? word + "s" : word;
}

/**
 * Escribe un número de raciones como fracción de cocina: 0.25 → "1/4",
 * 1.5 → "1 y 1/2", 2.75 → "2 y 3/4".
 *
 * Cubre cuartos Y tercios porque `quantizeServingCount` los produce los dos
 * (un tercio de bote es tan fácil de servir como un cuarto, y tener las dos
 * opciones reduce a la mitad el error del redondeo). Cualquier otro decimal
 * cae a un número normal en vez de inventarse una fracción rara: si algún
 * día aparece, se verá "1,2 botes", que es feo pero honesto.
 *
 * @param {number} value
 * @returns {string}
 */
function formatServingFraction(value) {
  var whole = Math.floor(value + 1e-9);
  var rest  = value - whole;
  var frac  = "";

  if (rest > 1e-9) {
    if      (Math.abs(rest - 0.25)   < 0.02) frac = "1/4";
    else if (Math.abs(rest - 1 / 3)  < 0.02) frac = "1/3";
    else if (Math.abs(rest - 0.5)    < 0.02) frac = "1/2";
    else if (Math.abs(rest - 2 / 3)  < 0.02) frac = "2/3";
    else if (Math.abs(rest - 0.75)   < 0.02) frac = "3/4";
    // Con punto, como TODO lo demás que imprime esta pantalla ("P 12.8 g",
    // "€1.5"). Esta línea ponía coma, y era la única: en español queda más
    // correcto, pero mezclar las dos notaciones en la misma tarjeta es peor
    // que elegir una. Además era coma fija, o sea que en inglés también.
    else return String(Math.round(value * 10) / 10);
  }

  if (!frac) return String(whole);
  if (whole === 0) return frac;
  return whole + conectorDeFraccion() + frac;
}

/**
 * La etiqueta de una RACIÓN en el idioma de ahora, singular o plural.
 *
 * Hermana de `etiquetaDeEnvase`, y por el mismo camino: primero el
 * diccionario inglés (`packages-en.js`, que trae las dos formas porque el
 * inglés no pluraliza con una "s"), y si no está, el español con sus
 * irregulares en `SERVING_PLURALS` ("calabacín" → "calabacines", que una
 * regla automática convertiría en "calabacíns").
 *
 * @param {string} label
 * @param {number} n
 * @returns {string}
 */
function etiquetaDeRacion(label, n) {
  if (typeof tPackageLabel === "function") {
    var traducida = tPackageLabel(label, n);
    if (traducida) return traducida;
  }
  if (typeof pluralizeServingLabel === "function") {
    return pluralizeServingLabel(label, n);
  }
  return pluralize(label, n);
}

/**
 * "· ≈ 65 g en seco" para los cereales que se miden cocidos
 * (COOKED_DRY_YIELD, packaging.js); "" para todo lo demás.
 * @param {string} name
 * @param {number} grams
 * @returns {string}
 */
function formatDryWeight(name, grams) {
  if (typeof gramosEnSeco !== "function") return "";
  var seco = gramosEnSeco(name, grams);
  if (!seco) return "";
  return ' <span class="food-qty__seco">· ' + escapeHtml(tFormat("ui.en_seco", { g: fmtUnit(seco, "g") })) + "</span>";
}

/**
 * Genera la frase de cantidad para food-meta: gramos por defecto, o una
 * medida práctica (cucharadas/unidades) cuando packaging.js lo indica.
 * Los gramos reales siempre se muestran entre paréntesis para que los
 * macros de al lado sigan siendo verificables.
 *
 * @param {number} grams
 * @param {object|null} info – entrada de envases de la tienda, o null
 * @param {string} [name] – nombre del ingrediente, para buscar su ración
 * @returns {string}
 */
function formatQuantityPhrase(grams, info, name, storeId, papel) {
  if (info && info.type === "spoonable") {
    var tbsp = grams / info.tablespoonG;
    if (tbsp >= 0.75) {
      var roundedTbsp = roundToHalf(tbsp);
      return "&asymp; " + formatHalfFraction(roundedTbsp) + " " +
        escapeHtml(etiquetaDeRacion("cucharada", roundedTbsp)) + " (" + escapeHtml(fmtUnitJunto(round0(grams), "g")) + ")";
    }
    var roundedTsp = roundToHalf(grams / info.teaspoonG);
    return "&asymp; " + formatHalfFraction(roundedTsp) + " " +
      escapeHtml(etiquetaDeRacion("cucharadita", roundedTsp)) + " (" + escapeHtml(fmtUnitJunto(round0(grams), "g")) + ")";
  }

  if (info && info.type === "perUnit") {
    var roundedUnits = roundToHalf(grams / info.gramsPerUnit);
    // `etiquetaDeRacion` y no `pluralize`: esta rama llevaba desde siempre
    // escribiendo la etiqueta española tal cual, así que la interfaz en
    // inglés decía "1 y 1/2 huevos". No daba ningún error -- es la misma
    // clase de fallo que persigue el punto 1 del ROADMAP.
    return "&asymp; " + formatHalfFraction(roundedUnits) + " " +
      escapeHtml(etiquetaDeRacion(info.unitLabel, roundedUnits)) + " (" + escapeHtml(fmtUnitJunto(round0(grams), "g")) + ")";
  }

  // El resto pasa por la RACIÓN de casa (js/data/servings.js): "4 yogures",
  // "media lata", "1/4 de bote". Hasta el 2026-09-13 esto devolvía gramos
  // secos y era el 93,6% de las filas que ve el usuario — medido sobre 3.565
  // filas de 100 semillas x 3 perfiles.
  //
  // Los gramos NO desaparecen, van entre paréntesis: quien pesa sigue
  // teniendo su número, y los macros de al lado siguen siendo comprobables.
  // Es la misma forma que ya tenían las cucharadas y los huevos.
  //
  // La cuenta la hace `servingCountFor` (js/core/servings.js), la MISMA
  // función que usa el motor para cuantizar. No se redondea aquí: si esta
  // línea hiciera su propia cuenta, la pantalla podría decir "4 yogures"
  // sobre unos macros de 568 g y nadie se enteraría (HANDOFF §7.10).
  if (typeof resolveServingUnit === "function") {
    var unit = resolveServingUnit(name, storeId, papel);
    if (unit && unit.g > 0) {
      var raciones = servingCountFor(grams, unit);
      if (raciones > 0) {
        return '<span class="food-qty">' + formatServingFraction(raciones) + " " +
          escapeHtml(etiquetaDeRacion(unit.label, raciones)) + "</span>" +
          ' <span class="food-qty__grams">(' + escapeHtml(fmtUnit(round0(grams), "g")) + ")</span>";
      }
    }
  }

  return escapeHtml(fmtUnit(round0(grams), "g"));
}

/**
 * Añade "s" al PRIMER token de una etiqueta de envase para pluralizarla
 * — suficiente para las etiquetas de packaging.js ("bote" → "botes",
 * "paquete (en crudo)" → "paquetes (en crudo)").
 * @param {string} label
 * @returns {string}
 */
function pluralizePackageLabel(label) {
  var parts = label.split(" ");
  parts[0] = parts[0] + "s";
  return parts.join(" ");
}

/**
 * La etiqueta de un envase en el idioma de ahora, en singular o plural.
 *
 * Sin traduccion cae al español y a su plural de siempre: media linea
 * entendible es mejor que ninguna, igual que en tFood().
 *
 * @param {string} label
 * @param {number} n
 * @returns {string}
 */
function etiquetaDeEnvase(label, n) {
  if (typeof tPackageLabel === "function") {
    var traducida = tPackageLabel(label, n);
    if (traducida) return traducida;
  }
  return (n > 1) ? pluralizePackageLabel(label) : label;
}

/**
 * Línea adicional bajo food-meta indicando qué envase comprar realmente
 * (bote, bolsa, lata...) para ingredientes de envase fijo o de cucharada.
 * Si hay un producto real verificado por EAN (js/data/real-ingredient-
 * matches.js) para este ingrediente, se muestra ESE producto y tamaño
 * reales en vez de la etiqueta genérica — con una insignia que lo marca
 * como verificado, para que se distinga claramente de una estimación.
 *
 * Si la cantidad usada supera un envase, dice cuántos hacen falta (ej.
 * 394g de sardinas en lata de 120g → "3x", no solo "de 120g", porque
 * comprar 3.3 latas no es real: se compran enteras).
 *
 * Vacía para ingredientes por unidad sin match real, o sin datos de
 * packaging (carne y pescado frescos, que sí se compran al peso real).
 *
 * El nº de paquetes y el precio vienen SIEMPRE de `purchase`
 * (resolvePurchaseCost(), pricing.js) — nunca se recalculan aquí con una
 * heurística de texto propia (ver "Bug real corregido 2026-08-13b" en la
 * cabecera del archivo: dos cálculos de paquetes independientes es
 * precisamente lo que causó que el precio mostrado no coincidiera con lo
 * que de verdad hacía falta comprar).
 *
 * @param {object|null} info – entrada de envases de la tienda (solo para el
 *   tamaño/etiqueta cuando NO hay match real; el nº de paquetes y precio
 *   vienen de `purchase`, no de aquí)
 * @param {object|null} realMatch – entrada de REAL_MATCH_CATALOGS
 * @param {object|null} purchase – resultado de resolvePurchaseCost()
 *   (pricing.js) para los gramos de ESTA fila — fuente única de verdad de
 *   `packagesToBuy`/`purchaseCost`
 * @returns {string}
 */
function formatPurchaseLine(info, realMatch, purchase, itemName, storeId) {
  // «Sin tienda» (2026-10-31): nada de «este producto exacto de Mercadona»;
  // la línea de siempre, con el envase genérico.
  if (realMatch && !(typeof modoSinTienda === "function" && modoSinTienda())) {
    if (_mismoEnvaseQueLaCompra(realMatch, purchase)) return formatRealMatchPurchaseLine(realMatch, purchase);
    // El producto verificado por su EAN (el de la nutrición) no es siempre el
    // envase que se cobra (2026-11-07): salía «Купить: Yogur griego natural
    // ligero Hacendado 2% MG (1000 г) · €1.45» y a la derecha «€1.45, 750 г»,
    // cuando el de 1 kg cuesta €2.20 y lo cobrado es el pack de 6 x 125 g. Se
    // nombra el producto que se cobra (product-links.js) con su envase.
    return _lineaDelEnvaseCobrado(purchase, itemName, storeId);
  }

  if (!info || info.type === "perUnit") return "";
  if (!purchase || !purchase.hasFixedPackage) return "";

  var priceNote = ' &middot; &euro;' + fmtEuros(purchase.purchaseCost);

  return '<div class="food-purchase">' + escapeHtml(t("ui.compra_dos_puntos")) + ' ' + escapeHtml(_textoDelEnvase(purchase)) + priceNote + '</div>';
}

/** «1 упаковка по 6 шт. (750 г)» / «2 упаковки … (750 г каждая)»: el envase que se cobra. */
function _textoDelEnvase(purchase) {
  return purchase.packagesToBuy > 1
    ? purchase.packagesToBuy + " " + etiquetaDeEnvase(purchase.packageLabel, purchase.packagesToBuy) + " (" + fmtUnitJunto(round0(purchase.packageSizeG), "g") + " " + t("ui.cada_uno") + ")"
    : "1 " + etiquetaDeEnvase(purchase.packageLabel, 1) + " (" + fmtUnitJunto(round0(purchase.packageSizeG), "g") + ")";
}

/**
 * ¿El producto verificado es el envase que se cobra? Se mira el tamaño (con
 * un 5 % de margen). El atún sale distinto (480 g con líquido, 360 g
 * escurrido) y es el mismo; el yogur (1 kg frente al pack de 750 g), no: en
 * los dos casos se nombra lo cobrado con su envase, que es lo que va a pagar.
 * Sin tamaño o sin envase fijo no hay nada que comparar.
 */
function _mismoEnvaseQueLaCompra(realMatch, purchase) {
  if (!realMatch || !realMatch.sizeG || !purchase || !purchase.hasFixedPackage || !(purchase.packageSizeG > 0)) return true;
  return Math.abs(realMatch.sizeG - purchase.packageSizeG) <= purchase.packageSizeG * 0.05;
}

/** La línea de compra con el producto que se cobra (si se conoce) y su envase. */
function _lineaDelEnvaseCobrado(purchase, itemName, storeId) {
  var producto = (itemName && typeof resolveShoppingProduct === "function") ? resolveShoppingProduct(itemName, storeId) : null;
  var nombre = (producto && producto.id && producto.name)
    ? '<span class="food-purchase__product">' + escapeHtml(producto.name) + '</span> &mdash; '
    : '';
  return '<div class="food-purchase">' + escapeHtml(t("ui.compra_dos_puntos")) + ' ' + nombre +
    escapeHtml(_textoDelEnvase(purchase)) + ' &middot; &euro;' + fmtEuros(purchase.purchaseCost) + '</div>';
}

/**
 * Línea de compra cuando SÍ hay un producto real verificado por EAN.
 * @param {object} realMatch – entrada de REAL_MATCH_CATALOGS
 * @param {object|null} purchase – ver formatPurchaseLine()
 * @returns {string}
 */
function formatRealMatchPurchaseLine(realMatch, purchase) {
  var badge = ' <span class="food-purchase__badge">' + escapeHtml(t("ui.verificado")) + '</span>';

  // Casos como "huevos enteros": se compran por unidades (docena/pack),
  // no tenemos un tamaño en gramos fiable para calcular cuántos packs, así
  // que tampoco se anota un precio de paquete aquí (sería ambiguo a qué
  // unidad se refiere).
  // El nombre del producto va en su propio <span>: es lo que pone en la
  // estantería del súper y NO se traduce nunca, y así se puede distinguir (a
  // simple vista y en el barrido de escanear-pantallas.js) del resto de la
  // línea, que sí está en el idioma de la persona.
  var producto = '<span class="food-purchase__product">' + escapeHtml(realMatch.productName) + '</span>';

  if (!realMatch.sizeG) {
    var packInfo = realMatch.units ? " (" + escapeHtml(t("ui.pack_de")) + " " + realMatch.units + ")" : "";
    return '<div class="food-purchase">' + escapeHtml(t("ui.compra_dos_puntos")) + ' ' + producto + packInfo + badge + '</div>';
  }

  var packagesToBuy = (purchase && purchase.hasFixedPackage) ? purchase.packagesToBuy : 1;
  var quantityPrefix = packagesToBuy > 1 ? packagesToBuy + "x " : "";
  var priceNote = (purchase && typeof purchase.purchaseCost === "number")
    ? ' &middot; &euro;' + fmtEuros(purchase.purchaseCost)
    : '';

  return (
    '<div class="food-purchase">' + escapeHtml(t("ui.compra_dos_puntos")) + ' ' + quantityPrefix + producto +
    ' (' + escapeHtml(fmtUnitJunto(round0(realMatch.sizeG), "g")) + ')' + priceNote + badge + '</div>'
  );
}

/**
 * Genera el HTML del footer de una tarjeta de toma (5 columnas de totales).
 * @param {object} total  – { protein, carbs, fat, cost }
 * @param {number} prep   – minutos de preparación
 * @returns {string}
 */
function renderMealFooter(total, prep) {
  return (
    '<div class="meal-footer">' +
      // Las cifras del pie: número y, pegada detrás, la unidad en <span class="u">.
      '<div>' + escapeHtml(t("ui.proteina")) + '<strong>' + fmtUnitHtml(round0(total.protein), "g") + '</strong></div>' +
      '<div>' + escapeHtml(t("ui.carbs"))    + '<strong>' + fmtUnitHtml(round0(total.carbs), "g")   + '</strong></div>' +
      '<div>' + escapeHtml(t("ui.grasas"))   + '<strong>' + fmtUnitHtml(round0(total.fat), "g")     + '</strong></div>' +
      '<div>' + escapeHtml(t("ui.coste"))    + '<strong>&euro;' + fmtEuros(total.cost) + '</strong></div>' +
      '<div>' + escapeHtml(t("ui.prep"))     + '<strong>' + fmtUnitHtml(prep || 0, "min")           + '</strong></div>' +
    '</div>'
  );
}
