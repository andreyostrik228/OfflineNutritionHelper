/**
 * js/data/shelf-life.js
 * ─────────────────────────────────────────────────────────────────────────
 * Vida útil ESTIMADA por rol de ingrediente, para los productos que no
 * traen fecha impresa (zanahorias sueltas, fruta a granel, pescadería).
 *
 * **Estos valores son ESTIMACIONES, no fechas de caducidad reales.** Nunca
 * se muestran en la UI como si fueran una fecha impresa en el envase: quien
 * los consume (`js/core/expiry.js`) marca siempre el origen como
 * `"estimated"` frente al `"user"` de una fecha introducida a mano. Es el
 * mismo criterio que el resto del proyecto aplica a la nutrición: un dato
 * aproximado se etiqueta como aproximado, nunca se disfraza de real.
 *
 * Criterio de las cifras: días desde la compra en condiciones domésticas
 * normales, producto sin abrir salvo que se indique. Son conservadoras a
 * propósito -- es mejor avisar un día antes de tiempo que un día tarde.
 * No proceden de una fuente oficial; si algún día se quiere precisión real
 * habría que apoyarse en AESAN/FSA, y entonces dejarían de ser estimaciones.
 *
 * Las claves son las que produce `normalizeIngredientKey()`
 * (`js/core/pricing.js`): minúsculas, sin acentos, sin puntuación.
 *
 * `storage` es el sitio POR DEFECTO donde se asume que se guarda ese
 * ingrediente. El usuario puede cambiarlo por entrada; preguntarlo en cada
 * alta sería fricción suficiente para que nadie lo rellene (ver el diseño
 * en STATE.md). Cambiar de sitio cambia la estimación: la misma zanahoria
 * dura ~28 días en nevera y ~14 en despensa.
 *
 * Cobertura: los 83 roles de `dishes.js`. Los 7 que faltaban (aceite de
 * oliva, ajo, carne picada mixta, cebolla, lechuga, pan blanco, salchichas)
 * se añadieron el 2026-09-04: entraron con platos nuevos y nadie les puso
 * vida útil, así que dos carnes frescas y una lechuga quedaban INVISIBLES
 * para la urgencia -- `resolveExpiry()` las daba por `unknown` y no pesaban
 * nada al elegir plato. Un rol ausente NO es un error --
 * `resolveExpiry()` devuelve `source:"unknown"` y ese ingrediente
 * simplemente no participa en la urgencia, nunca se inventa una fecha.
 * ─────────────────────────────────────────────────────────────────────────
 */

/** Multiplicador de vida útil según dónde se guarde, relativo a `storage`. */
var SHELF_LIFE_STORAGE = {
  congelador: "congelador",
  nevera: "nevera",
  despensa: "despensa"
};

/**
 * @type {Object<string, {storage:string, days:number}>}
 */
var SHELF_LIFE = {
  // ── Pescado fresco: lo más perecedero del catálogo ──────────────────
  "bacalao": { storage: "nevera", days: 2 },
  "lubina": { storage: "nevera", days: 2 },
  "merluza": { storage: "nevera", days: 2 },
  "rape": { storage: "nevera", days: 2 },
  "salmon": { storage: "nevera", days: 2 },
  "gamba cocida": { storage: "nevera", days: 3 },
  "langostino cocido": { storage: "nevera", days: 3 },

  // ── Carne fresca ────────────────────────────────────────────────────
  "carne picada 5% grasa": { storage: "nevera", days: 2 },
  "carne picada mixta": { storage: "nevera", days: 2 },
  "pavo picado": { storage: "nevera", days: 2 },
  "conejo": { storage: "nevera", days: 3 },
  "lomo de cerdo": { storage: "nevera", days: 3 },
  "muslo de pollo deshuesado": { storage: "nevera", days: 3 },
  "pechuga de pavo": { storage: "nevera", days: 3 },
  "pechuga de pollo": { storage: "nevera", days: 3 },
  "solomillo de ternera": { storage: "nevera", days: 4 },
  "ternera magra": { storage: "nevera", days: 4 },

  // ── Charcutería y loncheados ────────────────────────────────────────
  "salchichas": { storage: "nevera", days: 5 },
  "jamon cocido extra": { storage: "nevera", days: 7 },
  "pavo loncheado": { storage: "nevera", days: 7 },
  "jamon serrano": { storage: "nevera", days: 30 },

  // ── Lácteos y huevo ─────────────────────────────────────────────────
  "claras de huevo": { storage: "nevera", days: 5 },
  "leche semidesnatada": { storage: "nevera", days: 5 },
  "mozzarella light": { storage: "nevera", days: 7 },
  "queso fresco batido 0%": { storage: "nevera", days: 7 },
  "requeson": { storage: "nevera", days: 7 },
  "skyr natural": { storage: "nevera", days: 10 },
  "queso light": { storage: "nevera", days: 14 },
  "yogur griego ligero": { storage: "nevera", days: 14 },
  "huevos enteros": { storage: "nevera", days: 21 },

  // ── Proteína vegetal refrigerada ────────────────────────────────────
  "hummus": { storage: "nevera", days: 5 },
  "tofu firme": { storage: "nevera", days: 7 },
  "tempeh": { storage: "nevera", days: 10 },
  "edamame": { storage: "congelador", days: 365 },

  // ── Verdura y hortaliza fresca ──────────────────────────────────────
  "champinones": { storage: "nevera", days: 5 },
  "espinacas": { storage: "nevera", days: 5 },
  "lechuga": { storage: "nevera", days: 5 },
  "lechuga pepino": { storage: "nevera", days: 5 },
  "brocoli": { storage: "nevera", days: 7 },
  "coliflor": { storage: "nevera", days: 7 },
  "pepino": { storage: "nevera", days: 7 },
  "tomate": { storage: "despensa", days: 7 },
  "calabacin": { storage: "nevera", days: 10 },
  "pimiento": { storage: "nevera", days: 10 },
  "zanahoria": { storage: "nevera", days: 28 },
  "batata": { storage: "despensa", days: 30 },
  // Cebolla y ajo se guardan en seco y no se degradan de forma visible en
  // su primera mitad, al contrario que la zanahoria: por eso tienen vida
  // útil pero NO entran en PERISHABLE_KEYS.
  "cebolla": { storage: "despensa", days: 60 },
  "ajo": { storage: "despensa", days: 90 },

  // ── Fruta fresca ────────────────────────────────────────────────────
  "fresas": { storage: "nevera", days: 3 },
  "aguacate": { storage: "despensa", days: 4 },
  "pina": { storage: "despensa", days: 5 },
  "platano": { storage: "despensa", days: 5 },
  "kiwi": { storage: "despensa", days: 10 },
  "naranja": { storage: "despensa", days: 14 },
  "manzana": { storage: "despensa", days: 21 },

  // ── Patata: se compra CRUDA ─────────────────────────────────────────
  // El rol se llama "patata cocida" porque el plato la pesa cocida, pero
  // lo que entra en casa es patata cruda, que aguanta semanas en un sitio
  // fresco y oscuro. Hasta el 2026-12-16 decía "nevera, 4 días", como si
  // fuera patata ya cocida al vacío.
  "patata cocida": { storage: "despensa", days: 30 },

  // ── Arroz, pasta y grano: se COMPRAN SECOS ──────────────────────────
  // El rol se llama "cocido" porque el plato lo pesa cocido, pero lo que
  // entra en casa es el paquete seco ("paquete de 1 kg (rinde 2,3 kg
  // cocido)", packaging.js), y eso va al armario y dura un año. Hasta el
  // 2026-11-11 llevaban "nevera, 4 días": la despensa mandaba un kilo de
  // pasta seca a la nevera, le daba cuatro días, y el generador corría a
  // gastarlo como si se fuera a estropear (visto en el Chrome del dueño).
  "arroz blanco cocido": { storage: "despensa", days: 365 },
  "arroz integral cocido": { storage: "despensa", days: 365 },
  "cuscus cocido": { storage: "despensa", days: 365 },
  "pasta cocida": { storage: "despensa", days: 365 },
  "quinoa cocida": { storage: "despensa", days: 365 },
  "trigo sarraceno cocido": { storage: "despensa", days: 365 },

  // ── Pan ─────────────────────────────────────────────────────────────
  "pan blanco": { storage: "despensa", days: 3 },
  "pan integral": { storage: "despensa", days: 4 },
  "pan de centeno": { storage: "despensa", days: 5 },
  "pan de molde integral": { storage: "despensa", days: 7 },
  "tortillas de trigo": { storage: "despensa", days: 14 },
  "wrap proteico": { storage: "despensa", days: 14 },

  // ── Congelados ──────────────────────────────────────────────────────
  "frutos rojos congelados": { storage: "congelador", days: 365 },
  "verduras congeladas salteado": { storage: "congelador", days: 365 },

  // ── Legumbre y conserva (sin abrir) ─────────────────────────────────
  "alubias cocidas": { storage: "despensa", days: 365 },
  "garbanzos cocidos": { storage: "despensa", days: 365 },
  "lentejas cocidas": { storage: "despensa", days: 365 },
  "maiz dulce": { storage: "despensa", days: 730 },
  "atun al natural": { storage: "despensa", days: 730 },
  "caballa en lata": { storage: "despensa", days: 730 },
  "sardinas en lata": { storage: "despensa", days: 730 },

  // ── Seco y despensa larga ───────────────────────────────────────────
  "granola": { storage: "despensa", days: 120 },
  "nueces": { storage: "despensa", days: 120 },
  "tortitas de arroz": { storage: "despensa", days: 120 },
  "almendras": { storage: "despensa", days: 180 },
  "avena": { storage: "despensa", days: 180 },
  "cacahuetes": { storage: "despensa", days: 180 },
  "copos de maiz": { storage: "despensa", days: 180 },
  "mantequilla de cacahuete": { storage: "despensa", days: 180 },
  "aceite de oliva": { storage: "despensa", days: 730 },
  "mermelada light": { storage: "nevera", days: 30 },
  "miel": { storage: "despensa", days: 1095 }
};

/**
 * Ingredientes que se DEGRADAN PROGRESIVAMENTE, no que "están bien hasta
 * que caducan".
 *
 * Un plátano al cuarto día de cinco sigue siendo comestible y ya no apetece;
 * una lata de atún al mes 12 de 24 está exactamente igual que el día uno.
 * Para los primeros, avisar cuando quedan 2 días llega tarde: hay que
 * gastarlos en la PRIMERA MITAD de su vida, que es la ventana en la que
 * están buenos de verdad (ver `FRESH_WINDOW_RATIO` en `js/core/expiry.js`).
 *
 * Marcados a mano y no derivados de `days`, a propósito: la zanahoria dura
 * 28 días y es perecedera, y las galletas duran 120 y no lo son -- ningún
 * umbral sobre la duración separa bien los dos casos. Es conocimiento de
 * producto, no una fórmula.
 *
 * Fuera de esta lista quedan conservas, seco, congelados, panadería y
 * despensa larga: ahí la fecha de caducidad SÍ es la señal correcta.
 */
var PERISHABLE_KEYS = {
  // Pescado y marisco fresco
  "bacalao": true, "lubina": true, "merluza": true, "rape": true, "salmon": true,
  "gamba cocida": true, "langostino cocido": true,
  // Carne fresca
  "carne picada 5% grasa": true, "carne picada mixta": true,
  "pavo picado": true, "conejo": true,
  "lomo de cerdo": true, "muslo de pollo deshuesado": true, "pechuga de pavo": true,
  "pechuga de pollo": true, "solomillo de ternera": true, "ternera magra": true,
  // Charcutería abierta
  "jamon cocido extra": true, "pavo loncheado": true, "salchichas": true,
  // Lácteos frescos
  "claras de huevo": true, "leche semidesnatada": true, "mozzarella light": true,
  "queso fresco batido 0%": true, "requeson": true, "skyr natural": true,
  "yogur griego ligero": true,
  // Proteína vegetal fresca
  "hummus": true, "tofu firme": true, "tempeh": true,
  // Verdura y hortaliza
  "champinones": true, "espinacas": true, "lechuga": true,
  "lechuga pepino": true, "brocoli": true,
  "coliflor": true, "pepino": true, "tomate": true, "calabacin": true,
  "pimiento": true, "zanahoria": true,
  // Fruta
  "fresas": true, "aguacate": true, "pina": true, "platano": true, "kiwi": true,
  "naranja": true, "manzana": true,
  // El arroz, la pasta y el grano NO están: se compran secos (ver arriba,
  // "se COMPRAN SECOS"). La patata tampoco: se compra cruda y aguanta.
};

/**
 * Vida útil UNA VEZ ABIERTO, para lo que no es perecedero pero cuya cifra
 * de arriba describe el envase CERRADO.
 *
 * La sección "Legumbre y conserva" lo dice en su propio título: *(sin
 * abrir)*. Una lata de lentejas cerrada dura años; abierta, pasada a la
 * nevera, dura cinco días. Sin esta tabla el motor le seguía dando 365 y
 * la lata abierta no corría ninguna prisa -- que es justo al revés de lo
 * que pasa en una nevera de verdad.
 *
 * Las cuatro primeras cifras NO son mías: son las que publica Mercadona en
 * su propia API para el producto emparejado por EAN (ver el puente en
 * `js/core/expiry.js`). El resto sigue el mismo criterio conservador que
 * el resto del fichero.
 *
 * Fuera quedan a propósito la miel, el aceite y la mermelada: abrirlos no
 * cambia nada relevante, y la mermelada ya está anotada con su cifra de
 * bote abierto en nevera.
 *
 * @type {Object<string, number>}
 */
var OPENED_SHELF_LIFE = {
  // ── Conserva abierta: a la nevera y a gastarla ──────────────────────
  "lentejas cocidas": 5,   // Mercadona
  "alubias cocidas": 5,    // Mercadona
  "garbanzos cocidos": 5,  // misma familia que las dos de arriba
  "maiz dulce": 3,
  "atun al natural": 2,
  "caballa en lata": 2,
  "sardinas en lata": 2,
  // ── Tarro abierto ───────────────────────────────────────────────────
  "mantequilla de cacahuete": 90
};

/**
 * Días que le quedan a un envase ABIERTO de este ingrediente, si su cifra
 * normal describía el envase cerrado.
 * @param {string} key - clave ya normalizada
 * @returns {number|null} null si no hay cifra específica para abierto
 */
function getOpenedShelfLife(key) {
  var d = OPENED_SHELF_LIFE[key];
  return (typeof d === "number") ? d : null;
}

/**
 * ¿Este ingrediente se degrada progresivamente?
 * @param {string} key - clave ya normalizada
 * @returns {boolean}
 */
function isPerishable(key) {
  return PERISHABLE_KEYS[key] === true;
}

/**
 * Vida útil estimada de un ingrediente, opcionalmente en un sitio distinto
 * al que se asume por defecto.
 *
 * Guardar en otro sitio NO se modela con una tabla aparte por
 * almacenamiento -- eso multiplicaría 81 filas por 3 sin datos reales que
 * lo respalden. Se aplica un factor sobre la estimación base, que es
 * honesto sobre lo que es: una aproximación de una aproximación. Congelar
 * detiene el deterioro casi por completo; la despensa lo acelera frente a
 * la nevera.
 *
 * @param {string} key - clave ya normalizada (normalizeIngredientKey)
 * @param {string} [storage] - "nevera" | "despensa" | "congelador"
 * @returns {{days:number, storage:string}|null} null si no hay estimación
 */
function getShelfLife(key, storage) {
  var base = SHELF_LIFE[key];
  if (!base) return null;

  var where = storage || base.storage;
  if (where === base.storage) {
    return { days: base.days, storage: where };
  }

  // Factores deliberadamente groseros -- ver comentario de arriba.
  if (where === "congelador") {
    return { days: Math.max(base.days, 180), storage: where };
  }
  if (where === "nevera" && base.storage === "despensa") {
    return { days: Math.round(base.days * 1.5), storage: where };
  }
  if (where === "despensa" && base.storage === "nevera") {
    return { days: Math.max(1, Math.round(base.days * 0.5)), storage: where };
  }
  if (base.storage === "congelador") {
    // Descongelado: se comporta como fresco, no como congelado.
    return { days: where === "nevera" ? 2 : 1, storage: where };
  }

  return { days: base.days, storage: where };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { SHELF_LIFE: SHELF_LIFE, getShelfLife: getShelfLife,
    OPENED_SHELF_LIFE: OPENED_SHELF_LIFE, getOpenedShelfLife: getOpenedShelfLife };
}
