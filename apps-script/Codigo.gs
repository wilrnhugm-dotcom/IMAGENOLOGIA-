/**
 * ============================================================================
 *  UNIDAD DE GESTIÓN MÉDICA · IMAGENOLOGÍA
 *  Hospital de Nejapa · Red Nacional de Hospitales
 * ----------------------------------------------------------------------------
 *  Backend (Google Apps Script) del sistema de control de asistencia de
 *  pacientes a estudios de imagenología.
 *
 *  Vistas:
 *    /exec                 → Técnicos (control directo del paciente)
 *    /exec?vista=supervisor → Supervisores (radar en vivo, reportes, admin)
 *
 *  La hoja "Asistencia_Diaria" contiene la agenda del turno actual.
 *  La hoja "Historial" acumula todos los turnos cerrados (una fila por cita),
 *  lo que permite sacar reportes por rango de fechas.
 *  La hoja "Accesos" guarda los códigos que el supervisor asigna a cada técnico
 *  y sus permisos extra (switches): "Descarga reporte" y "Carga base".
 * ============================================================================
 */

var CONFIG = {
  APP_NOMBRE: 'Imagenología · Hospital de Nejapa',
  HOJA_AGENDA: 'Asistencia_Diaria',
  HOJA_HISTORIAL: 'Historial',
  HOJA_ACCESOS: 'Accesos',          // códigos de acceso de técnicos y supervisores
  HORAS_SESION: 6,                  // la sesión se renueva sola mientras se use
  ZONA_HORARIA: 'America/El_Salvador',
  ESQUEMA: '2'                      // versión de columnas (sube cuando se agregan columnas)
};

/**
 * SEDES DE IMAGENOLOGÍA · HOSPITAL DE NEJAPA
 * Nejapa tiene UNA sola sede: Imagenología General. Todas las citas van ahí.
 * (Si algún día se agrega otra sede, se añade aquí y en Comun.html → SEDES;
 *  con dos o más sedes se activan solos los traslados entre sedes.)
 */
var SEDES = { GENERAL: 'Imagenología General' };
var SEDE_PRINCIPAL = 'GENERAL';

// Ícono de la pestaña del navegador (logo de la Red Nacional de Hospitales · Nejapa).
// Se sirve desde GitHub (rama "nejapa"); Apps Script solo acepta una URL para el ícono.
var FAVICON_URL = 'https://raw.githubusercontent.com/wilrnhugm-dotcom/imagenologia-/nejapa/assets/favicon-nejapa.png';

// Orden de columnas de la agenda. NO cambiar el orden sin migrar las hojas.
var ENCABEZADOS_BASE = [
  'ID', 'Expediente', 'Paciente', 'Ubicación', 'Estudio', 'Equipo', 'Modalidad',
  'Fecha cita', 'Hora cita', 'Médico solicitante', 'Estado', 'Motivo', 'Comentario',
  'Técnico', 'Registrado', 'Cargado'
];
// Columnas nuevas (v2): sede y traslados. Van AL FINAL para no mover las anteriores.
var ENCABEZADOS_EXTRA = [
  'Sede', 'Sede actual', 'Traslado de', 'Traslado a', 'Área destino', 'Motivo traslado',
  'Justificación traslado', 'Trasladado por', 'Hora traslado', 'Recibido por', 'Hora recibido'
];
var X = {
  SEDE: 0, SEDE_ACTUAL: 1, TR_DE: 2, TR_A: 3, TR_AREA: 4, TR_MOTIVO: 5,
  TR_JUST: 6, TR_POR: 7, TR_HORA: 8, TR_RECIBIDO: 9, TR_RECIBIDO_HORA: 10
};
var ENCABEZADOS = ENCABEZADOS_BASE.concat(ENCABEZADOS_EXTRA);
var ENCABEZADOS_HISTORIAL = ENCABEZADOS_BASE.concat(['Turno cerrado']).concat(ENCABEZADOS_EXTRA);
var INICIO_EXTRA_AGENDA = ENCABEZADOS_BASE.length;          // 16 (base 0)
var INICIO_EXTRA_HISTORIAL = ENCABEZADOS_BASE.length + 1;   // 17 (base 0)

// Índices (base 0) de cada columna dentro de ENCABEZADOS.
var C = {
  ID: 0, EXPEDIENTE: 1, PACIENTE: 2, UBICACION: 3, ESTUDIO: 4, EQUIPO: 5, MODALIDAD: 6,
  FECHA: 7, HORA: 8, MEDICO: 9, ESTADO: 10, MOTIVO: 11, COMENTARIO: 12,
  TECNICO: 13, REGISTRADO: 14, CARGADO: 15, TURNO_CERRADO: 16
};

var ESTADOS = { PENDIENTE: 'Pendiente', ASISTIO: 'Asistió', AUSENTE: 'Ausente' };

var ENCABEZADOS_ACCESOS = ['Código', 'Nombre', 'Rol', 'Activo', 'Creado', 'Creado por', 'Último acceso', 'Descarga reporte', 'Carga base'];
var A = { CODIGO: 0, NOMBRE: 1, ROL: 2, ACTIVO: 3, CREADO: 4, CREADO_POR: 5, ULTIMO: 6, REPORTE: 7, CARGA: 8 };
var ROLES = { TECNICO: 'Técnico', SUPERVISOR: 'Supervisor' };

// Permisos extra que el supervisor puede encender (switch) a cada técnico.
// Los supervisores los tienen siempre.
var PERMISOS = {
  reporte: { columna: A.REPORTE, nombre: 'Descargar reporte' },
  carga:   { columna: A.CARGA,   nombre: 'Cargar nueva base' }
};

// ─────────────────────────────────────────────────────────────────────────────
//  ENTRADA WEB
// ─────────────────────────────────────────────────────────────────────────────

function doGet(e) {
  asegurarHojas_();
  var vista = (e && e.parameter && e.parameter.vista) || 'tecnico';
  var archivo = vista === 'supervisor' ? 'Supervisor' : 'Tecnico';
  var titulo = vista === 'supervisor' ? 'Radar Imagenología · Hospital de Nejapa' : 'Control de Pacientes · Imagenología Nejapa';
  return HtmlService.createTemplateFromFile(archivo)
    .evaluate()
    .setTitle(titulo)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setFaviconUrl(FAVICON_URL)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Inserta el contenido de otro archivo HTML del proyecto (estilos, scripts, logos). */
function include(nombre) {
  return HtmlService.createHtmlOutputFromFile(nombre).getContent();
}

/** Igual que include(), pero evalúa los <?!= ?> del archivo incluido. */
function incluirPlantilla(nombre) {
  return HtmlService.createTemplateFromFile(nombre).evaluate().getContent();
}

// ─────────────────────────────────────────────────────────────────────────────
//  HOJAS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Crea las hojas si no existen. Si "Asistencia_Diaria" tiene el formato viejo
 * (sin columna ID), se renombra a "Asistencia_Diaria_ANTIGUA_<fecha>" para no
 * perder nada y se crea una nueva con el formato actual.
 */
function asegurarHojas_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var agenda = ss.getSheetByName(CONFIG.HOJA_AGENDA);
  if (agenda && agenda.getLastColumn() > 0 && agenda.getRange(1, 1).getValue() !== 'ID') {
    agenda.setName(CONFIG.HOJA_AGENDA + '_ANTIGUA_' + fechaTexto_(new Date(), 'yyyyMMdd_HHmm'));
    agenda = null;
  }
  if (!agenda) agenda = crearHoja_(ss, CONFIG.HOJA_AGENDA, ENCABEZADOS);
  var historial = ss.getSheetByName(CONFIG.HOJA_HISTORIAL);
  if (!historial) historial = crearHoja_(ss, CONFIG.HOJA_HISTORIAL, ENCABEZADOS_HISTORIAL);
  var accesos = ss.getSheetByName(CONFIG.HOJA_ACCESOS);
  if (!accesos) {
    crearHoja_(ss, CONFIG.HOJA_ACCESOS, ENCABEZADOS_ACCESOS).getRange('A:A').setNumberFormat('@');
  } else if (accesos.getLastColumn() < ENCABEZADOS_ACCESOS.length) {
    // Hoja creada con la versión anterior: se agregan las columnas de permisos (no se borra nada).
    accesos.getRange(1, 1, 1, ENCABEZADOS_ACCESOS.length).setValues([ENCABEZADOS_ACCESOS])
      .setBackground('#10567F').setFontColor('#FFFFFF').setFontWeight('bold');
  }
  // Migración a columnas v2 (sede y traslados): se hace una sola vez y no borra nada.
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('ESQUEMA') !== CONFIG.ESQUEMA) {
    asegurarEncabezados_(agenda, ENCABEZADOS);
    asegurarEncabezados_(historial, ENCABEZADOS_HISTORIAL);
    props.setProperty('ESQUEMA', CONFIG.ESQUEMA);
  }
  return agenda;
}

/** Agrega al final las columnas que falten (con su encabezado), sin tocar los datos. */
function asegurarEncabezados_(hoja, encabezados) {
  if (hoja.getMaxColumns() < encabezados.length) {
    hoja.insertColumnsAfter(hoja.getMaxColumns(), encabezados.length - hoja.getMaxColumns());
  }
  var actuales = hoja.getRange(1, 1, 1, encabezados.length).getValues()[0];
  var cambio = false;
  for (var i = 0; i < encabezados.length; i++) {
    if (!actuales[i]) { actuales[i] = encabezados[i]; cambio = true; }
  }
  if (cambio) {
    hoja.getRange(1, 1, 1, encabezados.length).setValues([actuales])
      .setBackground('#10567F').setFontColor('#FFFFFF').setFontWeight('bold');
  }
}

function crearHoja_(ss, nombre, encabezados) {
  var hoja = ss.insertSheet(nombre);
  if (hoja.getMaxColumns() < encabezados.length) hoja.insertColumnsAfter(hoja.getMaxColumns(), encabezados.length - hoja.getMaxColumns());
  hoja.getRange(1, 1, 1, encabezados.length).setValues([encabezados])
    .setBackground('#10567F').setFontColor('#FFFFFF').setFontWeight('bold');
  hoja.setFrozenRows(1);
  // ID/expediente/fechas/horas como texto: evita que Sheets los convierta en números.
  hoja.getRange('A:B').setNumberFormat('@');
  hoja.getRange('H:I').setNumberFormat('@');
  return hoja;
}

function hojaAgenda_() { return asegurarHojas_(); }

/**
 * INSTALACIÓN (Hospital de Nejapa) · ejecútala UNA vez desde el editor:
 * pide los permisos y crea las hojas Asistencia_Diaria, Historial y Accesos.
 */
function instalarNejapa() {
  asegurarHojas_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ['Hoja 1', 'Sheet1', 'Hoja1'].forEach(function (n) {
    var h = ss.getSheetByName(n);
    if (h && ss.getSheets().length > 1 && h.getLastRow() === 0) ss.deleteSheet(h);
  });
  // Solo para que Apps Script pida desde ya el permiso que usa el reporte en Excel.
  if (false) UrlFetchApp.fetch('https://www.google.com');
  Logger.log('Listo: hojas creadas en "' + ss.getName() + '". Ahora implementa como aplicación web.');
}

function leerFilas_(hoja, columnas) {
  var ultima = hoja.getLastRow();
  if (ultima < 2) return [];
  return hoja.getRange(2, 1, ultima - 1, columnas).getValues();
}

// ─────────────────────────────────────────────────────────────────────────────
//  CARGA DE AGENDA
//  El Excel se lee en el navegador (SheetJS) y llega aquí ya normalizado:
//  [{expediente, paciente, ubicacion, estudio, equipo, modalidad, fecha, hora, medico}]
// ─────────────────────────────────────────────────────────────────────────────

function registrarAgenda(token, filas) {
  exigirPermiso_(token, 'carga'); // supervisores, o técnicos con el switch "Cargar nueva base"
  if (!filas || !filas.length) return { exito: false, mensaje: 'El archivo no tiene pacientes.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var hoja = hojaAgenda_();
    var existentes = {};
    leerFilas_(hoja, ENCABEZADOS.length).forEach(function (f) { existentes[claveCita_(f[C.EXPEDIENTE], f[C.ESTUDIO], f[C.FECHA], f[C.HORA])] = true; });

    var ahora = fechaTexto_(new Date(), 'yyyy-MM-dd HH:mm:ss');
    var nuevas = [], duplicados = 0;
    filas.forEach(function (p) {
      var expediente = limpiar_(p.expediente);
      if (!expediente) return;
      var clave = claveCita_(expediente, p.estudio, p.fecha, p.hora);
      if (existentes[clave]) { duplicados++; return; }
      existentes[clave] = true;
      var fila = new Array(ENCABEZADOS.length).fill('');
      fila[C.ID] = nuevoId_();
      fila[C.EXPEDIENTE] = expediente;
      fila[C.PACIENTE] = limpiar_(p.paciente).toUpperCase();
      fila[C.UBICACION] = limpiar_(p.ubicacion);
      fila[C.ESTUDIO] = limpiar_(p.estudio);
      fila[C.EQUIPO] = limpiar_(p.equipo);
      fila[C.MODALIDAD] = limpiar_(p.modalidad) || detectarModalidad_(p.equipo + ' ' + p.estudio);
      fila[C.FECHA] = limpiar_(p.fecha);
      fila[C.HORA] = limpiar_(p.hora);
      fila[C.MEDICO] = limpiar_(p.medico);
      fila[C.ESTADO] = ESTADOS.PENDIENTE;
      fila[C.CARGADO] = ahora;
      var sede = sedeDe_(p.equipo, p.estudio);
      fila[INICIO_EXTRA_AGENDA + X.SEDE] = sede;
      fila[INICIO_EXTRA_AGENDA + X.SEDE_ACTUAL] = sede;
      nuevas.push(fila);
    });

    if (nuevas.length) {
      var desde = hoja.getLastRow() + 1;
      hoja.getRange(desde, 1, nuevas.length, 1).setNumberFormat('@'); // el ID siempre como texto
      hoja.getRange(desde, 1, nuevas.length, ENCABEZADOS.length).setValues(nuevas);
    }
    var msg = 'Se cargaron ' + nuevas.length + ' pacientes a ' + SEDES[SEDE_PRINCIPAL] + '.';
    if (duplicados) msg += ' Se omitieron ' + duplicados + ' citas que ya estaban cargadas.';
    return { exito: true, mensaje: msg, insertados: nuevas.length, duplicados: duplicados };
  } catch (err) {
    return { exito: false, mensaje: 'No se pudo cargar la agenda: ' + err.message };
  } finally {
    lock.releaseLock();
  }
}

function claveCita_(expediente, estudio, fecha, hora) {
  return [expediente, estudio, fecha, hora].map(function (v) { return limpiar_(v).toLowerCase(); }).join('|');
}

/** Clasifica el estudio/equipo en una modalidad de imagen. */
function detectarModalidad_(texto) {
  var t = quitarAcentos_(String(texto || '')).toUpperCase();
  var reglas = [
    ['RM', /RESONANCIA|\bRMN?\b|\bMRI\b|\bIRM\b/],
    ['TAC', /TOMOGRAF|\bTAC\b|\bTC\b|\bCT\b|ANGIOTAC|UROTAC/],
    ['MAMOGRAFÍA', /MAMOGRAF|\bMAMO\b|TOMOSINTESIS/],
    ['DENSITOMETRÍA', /DENSITOMETR|\bDMO\b|\bDXA\b/],
    ['FLUOROSCOPÍA', /FLUORO|ESOFAGOGRAMA|SERIE GASTRO|TRANSITO INTESTINAL|COLON POR ENEMA|UROGRAF|CISTOGRAF|HISTEROSALPING|FISTULOGRAF|DEFECOGRAF/],
    ['INTERVENCIONISMO', /ANGIOGRAF|INTERVENC|EMBOLIZ|ARTERIOGRAF|FLEBOGRAF|BIOPSIA|DRENAJE/],
    ['ULTRASONIDO', /ULTRASON|ULTRASONOGRAF|\bUSG?\b|ECOGRAF|\bECO\b|DOPPLER|SONOGRAF/],
    ['RAYOS X', /RAYOS|\bRX\b|RADIOGRAF|\bRX\.|PLACA|PORTATIL/]
  ];
  for (var i = 0; i < reglas.length; i++) if (reglas[i][1].test(t)) return reglas[i][0];
  return 'OTROS';
}

/** Sede donde se realiza el estudio (Nejapa: siempre Imagenología General). */
function sedeDe_(equipo, estudio) {
  return SEDE_PRINCIPAL; // Nejapa: una sola sede
}

function sedeValida_(s) { return SEDES.hasOwnProperty(s) ? s : ''; }

// ─────────────────────────────────────────────────────────────────────────────
//  CONSULTAS
// ─────────────────────────────────────────────────────────────────────────────

/** Agenda completa del turno actual (todas las citas con su estado). */
function obtenerAgenda(token) {
  sesion_(token);
  repararIds_();
  return agenda_();
}

/**
 * ID nuevo para una cita. Empieza con letra para que Google Sheets nunca lo
 * convierta en número (un ID como "3520695781324e60" Sheets lo leía como
 * 3.52e+72; con el punto, Firebase no acepta la ruta y el paciente se trababa).
 */
function nuevoId_() {
  return 'c' + Utilities.getUuid().replace(/-/g, '').slice(0, 15);
}

/** Corrige los IDs de la agenda que Sheets convirtió en número o que traen caracteres no válidos. */
function repararIds_() {
  var hoja = hojaAgenda_();
  var n = hoja.getLastRow() - 1;
  if (n < 1) return;
  var rango = hoja.getRange(2, 1, n, 1);
  var ids = rango.getValues();
  var malos = ids.some(function (f) { return f[0] !== '' && (typeof f[0] !== 'string' || !/^[A-Za-z0-9_-]+$/.test(f[0])); });
  if (!malos) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ids = rango.getValues(); // se relee ya con el candado
    ids.forEach(function (f) {
      if (f[0] !== '' && (typeof f[0] !== 'string' || !/^[A-Za-z0-9_-]+$/.test(f[0]))) f[0] = nuevoId_();
    });
    rango.setNumberFormat('@');
    rango.setValues(ids);
  } finally {
    lock.releaseLock();
  }
}

function agenda_() {
  return leerFilas_(hojaAgenda_(), ENCABEZADOS.length)
    .filter(function (f) { return f[C.ID]; })
    .map(function (f) { return filaAObjeto_(f, false); });
}

/** Convierte una fila (de la agenda o del historial) en objeto. */
function filaAObjeto_(f, esHistorial) {
  var x0 = esHistorial ? INICIO_EXTRA_HISTORIAL : INICIO_EXTRA_AGENDA;
  var ex = function (k) { return f.length > x0 + k ? f[x0 + k] : ''; };
  // La sede se recalcula siempre con la regla actual de equipos (así se corrigen
  // también las citas que ya estaban cargadas). Solo un traslado la cambia.
  var sede = sedeDe_(f[C.EQUIPO], f[C.ESTUDIO]);
  var trasladado = limpiar_(ex(X.TR_DE)) && sedeValida_(limpiar_(ex(X.TR_A)));
  return {
    sede: sede,
    sedeActual: trasladado ? sedeValida_(limpiar_(ex(X.TR_A))) : sede,
    trDe: limpiar_(ex(X.TR_DE)),
    trA: limpiar_(ex(X.TR_A)),
    trArea: limpiar_(ex(X.TR_AREA)),
    trMotivo: limpiar_(ex(X.TR_MOTIVO)),
    trJust: limpiar_(ex(X.TR_JUST)),
    trPor: limpiar_(ex(X.TR_POR)),
    trHora: valorTexto_(ex(X.TR_HORA), 'yyyy-MM-dd HH:mm:ss'),
    trRecibido: limpiar_(ex(X.TR_RECIBIDO)),
    trRecibidoHora: valorTexto_(ex(X.TR_RECIBIDO_HORA), 'yyyy-MM-dd HH:mm:ss'),
    id: String(f[C.ID]),
    expediente: String(f[C.EXPEDIENTE]),
    paciente: String(f[C.PACIENTE]),
    ubicacion: String(f[C.UBICACION]),
    estudio: String(f[C.ESTUDIO]),
    equipo: String(f[C.EQUIPO]),
    modalidad: String(f[C.MODALIDAD] || 'OTROS'),
    fecha: valorTexto_(f[C.FECHA], 'dd/MM/yyyy'),
    hora: valorTexto_(f[C.HORA], 'HH:mm'),
    medico: String(f[C.MEDICO]),
    estado: String(f[C.ESTADO] || ESTADOS.PENDIENTE),
    motivo: String(f[C.MOTIVO]),
    comentario: String(f[C.COMENTARIO]),
    tecnico: String(f[C.TECNICO]),
    registrado: valorTexto_(f[C.REGISTRADO], 'yyyy-MM-dd HH:mm:ss'),
    turno: esHistorial ? valorTexto_(f[C.TURNO_CERRADO], 'yyyy-MM-dd HH:mm') : ''
  };
}

// ─────────────────────────────────────────────────────────────────────────────
//  REGISTRO DE ASISTENCIA
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Guarda el resultado de una cita. Si otra persona ya la registró se devuelve
 * {conflicto:true} y no se sobrescribe.
 */
function guardarAsistencia(token, id, estado, motivo, comentario) {
  var tecnico = sesion_(token).nombre; // el nombre lo pone el servidor, no el navegador
  if ([ESTADOS.ASISTIO, ESTADOS.AUSENTE].indexOf(estado) === -1) return { exito: false, mensaje: 'Estado inválido.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var hoja = hojaAgenda_();
    var fila = buscarFila_(hoja, id);
    if (!fila) return { exito: false, mensaje: 'La cita ya no está en la agenda.' };
    var actual = hoja.getRange(fila, C.ESTADO + 1, 1, 4).getValues()[0];
    if (actual[0] && actual[0] !== ESTADOS.PENDIENTE && actual[3] && actual[3] !== tecnico) {
      return { exito: false, conflicto: true, mensaje: 'Ya fue registrada por ' + actual[3] + '.' };
    }
    var registrado = fechaTexto_(new Date(), 'yyyy-MM-dd HH:mm:ss');
    hoja.getRange(fila, C.ESTADO + 1, 1, 5).setValues([[
      estado,
      estado === ESTADOS.AUSENTE ? limpiar_(motivo) : '',
      limpiar_(comentario),
      limpiar_(tecnico),
      registrado
    ]]);
    return { exito: true, registrado: registrado };
  } finally {
    lock.releaseLock();
  }
}

/** Devuelve una cita a "Pendiente" (auditoría del supervisor o "deshacer" del técnico). */
function restaurarPaciente(token, id) {
  sesion_(token);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var hoja = hojaAgenda_();
    var fila = buscarFila_(hoja, id);
    if (!fila) return false;
    hoja.getRange(fila, C.ESTADO + 1, 1, 5).setValues([[ESTADOS.PENDIENTE, '', '', '', '']]);
    return true;
  } finally {
    lock.releaseLock();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  TRASLADOS ENTRE SEDES (solo si hay dos o más sedes)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Envía un paciente pendiente a la otra sede. La justificación es obligatoria.
 * El aviso en vivo (alerta) lo maneja Firebase; aquí queda el registro oficial.
 */
function trasladarPaciente(token, id, destino, area, motivo, justificacion) {
  var yo = sesion_(token);
  if (Object.keys(SEDES).length < 2) return { exito: false, mensaje: 'Hospital de Nejapa tiene una sola sede de Imagenología: no hay traslados entre sedes.' };
  destino = sedeValida_(destino);
  motivo = limpiar_(motivo);
  justificacion = limpiar_(justificacion);
  if (!destino) return { exito: false, mensaje: 'Elige la sede de destino.' };
  if (!motivo) return { exito: false, mensaje: 'Elige el motivo del traslado.' };
  if (justificacion.length < 10) return { exito: false, mensaje: 'Escribe la justificación del traslado (mínimo 10 caracteres).' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var hoja = hojaAgenda_();
    var fila = buscarFila_(hoja, id);
    if (!fila) return { exito: false, mensaje: 'La cita ya no está en la agenda.' };
    var f = hoja.getRange(fila, 1, 1, ENCABEZADOS.length).getValues()[0];
    if (f[C.ESTADO] === ESTADOS.ASISTIO || f[C.ESTADO] === ESTADOS.AUSENTE) {
      return { exito: false, mensaje: 'Este paciente ya fue registrado por ' + (f[C.TECNICO] || 'otro técnico') + '; ya no se puede trasladar.' };
    }
    var p = filaAObjeto_(f, false);
    if (p.sedeActual === destino) return { exito: false, mensaje: 'El paciente ya está asignado a ' + SEDES[destino] + '.' };
    var hora = fechaTexto_(new Date(), 'yyyy-MM-dd HH:mm:ss');
    hoja.getRange(fila, INICIO_EXTRA_AGENDA + 1, 1, ENCABEZADOS_EXTRA.length).setValues([[
      p.sede, destino, p.sedeActual, destino, limpiar_(area), motivo, justificacion, yo.nombre, hora, '', ''
    ]]);
    return { exito: true, de: p.sedeActual, a: destino, hora: hora, mensaje: 'Traslado registrado hacia ' + SEDES[destino] + '.' };
  } finally {
    lock.releaseLock();
  }
}

/** La sede que recibe confirma que el paciente llegó (apaga la alerta para todos). */
function confirmarTraslado(token, id) {
  var yo = sesion_(token);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var hoja = hojaAgenda_();
    var fila = buscarFila_(hoja, id);
    if (!fila) return { exito: false, mensaje: 'La cita ya no está en la agenda.' };
    var col = INICIO_EXTRA_AGENDA + X.TR_RECIBIDO + 1;
    var actual = hoja.getRange(fila, col, 1, 2).getValues()[0];
    if (limpiar_(actual[0])) return { exito: true, yaRecibido: true, por: actual[0] };
    hoja.getRange(fila, col, 1, 2).setValues([[yo.nombre, fechaTexto_(new Date(), 'yyyy-MM-dd HH:mm:ss')]]);
    return { exito: true };
  } finally {
    lock.releaseLock();
  }
}

function buscarFila_(hoja, id) {
  var ultima = hoja.getLastRow();
  if (ultima < 2) return 0;
  var ids = hoja.getRange(2, 1, ultima - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return 0;
}

// ─────────────────────────────────────────────────────────────────────────────
//  CIERRE DE TURNO
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Mueve toda la agenda al "Historial" (con la fecha de cierre) y la limpia.
 * Lo hace el supervisor, o un técnico que tenga encendidos LOS DOS switches
 * (Descargar reporte + Cargar base), para vaciar la base y subir la nueva.
 */
function cerrarTurno(token) {
  exigirPermiso_(token, ['carga', 'reporte']);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var hoja = hojaAgenda_();
    var filas = leerFilas_(hoja, ENCABEZADOS.length).filter(function (f) { return f[C.ID]; });
    if (!filas.length) return { exito: false, mensaje: 'No hay pacientes en la agenda.' };
    var cierre = fechaTexto_(new Date(), 'yyyy-MM-dd HH:mm');
    var historial = ss.getSheetByName(CONFIG.HOJA_HISTORIAL);
    asegurarEncabezados_(historial, ENCABEZADOS_HISTORIAL);
    // Historial = columnas base + "Turno cerrado" + columnas de sede/traslado.
    var datos = filas.map(function (f) {
      return f.slice(0, INICIO_EXTRA_AGENDA).concat([cierre]).concat(f.slice(INICIO_EXTRA_AGENDA, ENCABEZADOS.length));
    });
    historial.getRange(historial.getLastRow() + 1, 1, datos.length, ENCABEZADOS_HISTORIAL.length).setValues(datos);
    hoja.getRange(2, 1, hoja.getLastRow() - 1, ENCABEZADOS.length).clearContent();
    var asistio = filas.filter(function (f) { return f[C.ESTADO] === ESTADOS.ASISTIO; }).length;
    var ausente = filas.filter(function (f) { return f[C.ESTADO] === ESTADOS.AUSENTE; }).length;
    return {
      exito: true,
      mensaje: 'Turno archivado (' + filas.length + ' citas: ' + asistio + ' asistieron, ' + ausente + ' no asistieron).'
    };
  } finally {
    lock.releaseLock();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  REPORTES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Datos para el reporte.
 * filtros.origen: 'actual' (turno en curso) | 'historial' (turnos cerrados)
 * filtros.desde / filtros.hasta: 'yyyy-MM-dd' (solo historial, por fecha de cierre)
 */
function obtenerDatosReporte(token, filtros) {
  exigirPermiso_(token, 'reporte'); // supervisores, o técnicos con el switch "Descargar reporte"
  filtros = filtros || {};
  if (filtros.origen !== 'historial') return agenda_();
  var hoja = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA_HISTORIAL);
  var desde = filtros.desde || '0000-00-00', hasta = (filtros.hasta || '9999-99-99') + ' 99';
  return leerFilas_(hoja, ENCABEZADOS_HISTORIAL.length)
    .filter(function (f) { return f[C.ID]; })
    .map(function (f) { return filaAObjeto_(f, true); })
    .filter(function (p) { return p.turno >= desde && p.turno <= hasta; });
}

/**
 * Crea el reporte de Excel (Resumen, Asistieron, No asistieron, Pendientes) y
 * lo devuelve como archivo .xlsx (base64) para que el navegador lo descargue
 * directo a la PC. La hoja temporal de Google Sheets que se usa para armarlo
 * se envía a la papelera al terminar: no queda nada abierto en Sheets.
 * `filas` llega ya filtrado desde el navegador.
 */
function generarReporteExcel(token, filas, info) {
  var yo = exigirPermiso_(token, 'reporte');
  info = info || {};
  // Si lo descarga un técnico, el nombre lo pone el servidor.
  if (yo.rol !== ROLES.SUPERVISOR || !info.generadoPor) info.generadoPor = yo.nombre;
  if (!filas || !filas.length) return { exito: false, mensaje: 'No hay datos para el reporte.' };

  var asistio = filas.filter(function (p) { return p.estado === ESTADOS.ASISTIO; });
  var ausente = filas.filter(function (p) { return p.estado === ESTADOS.AUSENTE; });
  var pendiente = filas.filter(function (p) { return p.estado !== ESTADOS.ASISTIO && p.estado !== ESTADOS.AUSENTE; });
  var procesados = asistio.length + ausente.length;

  var nombre = 'Reporte_Imagenologia_' + fechaTexto_(new Date(), 'yyyy-MM-dd_HHmm');
  var ss = SpreadsheetApp.create(nombre);
  var AZUL = '#10567F', CIAN = '#00B2E3';

  // ── Resumen ──
  var r = ss.getSheets()[0];
  r.setName('Resumen');
  r.getRange('A1:F1').merge().setValue('HOSPITAL DE NEJAPA · RED NACIONAL DE HOSPITALES')
    .setFontWeight('bold').setFontColor('#FFFFFF').setBackground(AZUL).setHorizontalAlignment('center').setFontSize(13);
  r.getRange('A2:F2').merge().setValue('Reporte de asistencia · Imagenología · ' + (info.titulo || 'Turno actual'))
    .setFontColor('#FFFFFF').setBackground(CIAN).setHorizontalAlignment('center').setFontWeight('bold');
  r.getRange('A3:F3').merge().setValue('Generado: ' + fechaTexto_(new Date(), 'dd/MM/yyyy HH:mm') + (info.generadoPor ? ' · por ' + info.generadoPor : ''))
    .setFontColor('#64748B').setHorizontalAlignment('center').setFontStyle('italic');

  var kpis = [
    ['Indicador', 'Valor'],
    ['Citas en el reporte', filas.length],
    ['Asistieron', asistio.length],
    ['No asistieron', ausente.length],
    ['Pendientes / sin registrar', pendiente.length],
    ['Tasa de asistencia (sobre registrados)', procesados ? asistio.length / procesados : 0],
    ['Tasa de inasistencia (sobre registrados)', procesados ? ausente.length / procesados : 0]
  ];
  r.getRange(5, 1, kpis.length, 2).setValues(kpis);
  r.getRange(10, 2, 2, 1).setNumberFormat('0.0%');
  estiloTabla_(r.getRange(5, 1, kpis.length, 2), AZUL);

  // Asistencia por modalidad
  var porModalidad = {};
  filas.forEach(function (p) {
    var m = p.modalidad || 'OTROS';
    porModalidad[m] = porModalidad[m] || [0, 0, 0];
    porModalidad[m][p.estado === ESTADOS.ASISTIO ? 0 : p.estado === ESTADOS.AUSENTE ? 1 : 2]++;
  });
  var tablaMod = [['Modalidad', 'Asistieron', 'No asistieron', 'Pendientes', 'Total']];
  Object.keys(porModalidad).sort().forEach(function (m) {
    var v = porModalidad[m];
    tablaMod.push([m, v[0], v[1], v[2], v[0] + v[1] + v[2]]);
  });
  var filaMod = 5 + kpis.length + 2;
  r.getRange(filaMod - 1, 1).setValue('ASISTENCIA POR MODALIDAD').setFontWeight('bold').setFontColor(AZUL);
  r.getRange(filaMod, 1, tablaMod.length, 5).setValues(tablaMod);
  estiloTabla_(r.getRange(filaMod, 1, tablaMod.length, 5), AZUL);

  // Motivos de inasistencia
  var motivos = {};
  ausente.forEach(function (p) { var m = p.motivo || 'Sin motivo'; motivos[m] = (motivos[m] || 0) + 1; });
  var tablaMot = [['Motivo de inasistencia', 'Pacientes', '% de ausentes']];
  Object.keys(motivos).sort(function (a, b) { return motivos[b] - motivos[a]; }).forEach(function (m) {
    tablaMot.push([m, motivos[m], motivos[m] / ausente.length]);
  });
  if (tablaMot.length === 1) tablaMot.push(['(sin inasistencias)', 0, 0]);
  var filaMot = filaMod + tablaMod.length + 3;
  r.getRange(filaMot - 1, 1).setValue('MOTIVOS DE INASISTENCIA').setFontWeight('bold').setFontColor('#BE123C');
  r.getRange(filaMot, 1, tablaMot.length, 3).setValues(tablaMot);
  r.getRange(filaMot + 1, 3, tablaMot.length - 1, 1).setNumberFormat('0.0%');
  estiloTabla_(r.getRange(filaMot, 1, tablaMot.length, 3), '#BE123C');

  // Por sede y traslados
  var tablaSede = [['Sede', 'Citas', 'Asistieron', 'No asistieron', 'Pendientes', 'Recibidos por traslado']];
  Object.keys(SEDES).forEach(function (s) {
    var de = filas.filter(function (p) { return (p.sedeActual || p.sede) === s; });
    tablaSede.push([SEDES[s], de.length,
      de.filter(function (p) { return p.estado === ESTADOS.ASISTIO; }).length,
      de.filter(function (p) { return p.estado === ESTADOS.AUSENTE; }).length,
      de.filter(function (p) { return p.estado !== ESTADOS.ASISTIO && p.estado !== ESTADOS.AUSENTE; }).length,
      de.filter(function (p) { return p.trA === s && p.trDe; }).length]);
  });
  var filaSede = filaMot + tablaMot.length + 3;
  r.getRange(filaSede - 1, 1).setValue('POR SEDE (donde se atendió)').setFontWeight('bold').setFontColor('#4F46E5');
  r.getRange(filaSede, 1, tablaSede.length, 6).setValues(tablaSede);
  estiloTabla_(r.getRange(filaSede, 1, tablaSede.length, 6), '#4F46E5');

  r.setColumnWidth(1, 300);
  r.setColumnWidths(2, 5, 120);

  // Gráficos
  r.getRange('H5:I7').setValues([['Estado', 'Pacientes'], ['Asistieron', asistio.length], ['No asistieron', ausente.length]]).setFontColor('#FFFFFF');
  r.insertChart(r.newChart().setChartType(Charts.ChartType.PIE).addRange(r.getRange('H5:I7'))
    .setPosition(5, 7, 0, 0).setOption('title', 'Asistencia de pacientes').setOption('pieHole', 0.45)
    .setOption('colors', ['#10B981', '#F43F5E']).setOption('width', 420).setOption('height', 260).build());
  if (tablaMot.length > 1 && ausente.length) {
    r.insertChart(r.newChart().setChartType(Charts.ChartType.BAR).addRange(r.getRange(filaMot, 1, tablaMot.length, 2))
      .setPosition(19, 7, 0, 0).setOption('title', 'Motivos de inasistencia').setOption('legend', { position: 'none' })
      .setOption('colors', ['#F43F5E']).setOption('width', 420).setOption('height', 260).build());
  }

  // ── Detalle ──
  var nombreSede = function (s) { return SEDES[s] || ''; };
  var columnas = ['Expediente', 'Paciente', 'Estudio', 'Modalidad', 'Equipo', 'Sede', 'Ubicación', 'Fecha cita', 'Hora cita', 'Técnico', 'Registrado'];
  var base = function (p) { return [p.expediente, p.paciente, p.estudio, p.modalidad, p.equipo, nombreSede(p.sedeActual || p.sede) + (p.trDe ? ' (trasladado)' : ''), p.ubicacion, p.fecha, p.hora, p.tecnico, p.registrado]; };
  hojaDetalle_(ss, 'Asistieron', columnas, asistio.map(base), '#059669');
  hojaDetalle_(ss, 'No asistieron', columnas.concat(['Motivo', 'Comentario']),
    ausente.map(function (p) { return base(p).concat([p.motivo, p.comentario]); }), '#BE123C');
  hojaDetalle_(ss, 'Pendientes', columnas.slice(0, 9), pendiente.map(function (p) { return base(p).slice(0, 9); }), '#D97706');

  // ── Uso de equipos (estudios realizados = pacientes que asistieron) ──
  var equipos = {}, estudios = {};
  var tipos = TIPOS_ESTUDIO.map(function (t) { return { nombre: t[0], re: t[1], realizados: 0, total: 0 }; });
  filas.forEach(function (p) {
    var nom = limpiar_(p.equipo).toUpperCase() || ('SIN EQUIPO · ' + (p.modalidad || 'OTROS'));
    var e = equipos[nom] = equipos[nom] || { sede: {}, modalidad: p.modalidad, total: 0, hechos: 0, ausentes: 0, doppler: 0 };
    var hecho = p.estado === ESTADOS.ASISTIO;
    var texto = quitarAcentos_(String(p.estudio || '') + ' ' + String(p.equipo || '')).toUpperCase();
    e.sede[nombreSede(p.sedeActual || p.sede)] = true;
    e.total++;
    if (hecho) e.hechos++;
    if (p.estado === ESTADOS.AUSENTE) e.ausentes++;
    if (hecho && /DOPPLER/.test(texto)) e.doppler++;
    var est = limpiar_(p.estudio).toUpperCase() || '(sin estudio)';
    var s = estudios[est] = estudios[est] || { modalidad: p.modalidad, total: 0, hechos: 0 };
    s.total++; if (hecho) s.hechos++;
    tipos.forEach(function (t) { if (t.re.test(texto)) { t.total++; if (hecho) t.realizados++; } });
  });
  var tablaEq = Object.keys(equipos).sort(function (a, b) { return equipos[b].hechos - equipos[a].hechos || a.localeCompare(b); }).map(function (n) {
    var e = equipos[n];
    return [n, Object.keys(e.sede).join(' / '), e.modalidad, e.total, e.hechos, e.ausentes, e.total - e.hechos - e.ausentes, e.doppler];
  });
  var hEq = hojaDetalle_(ss, 'Uso de equipos', ['Equipo', 'Sede', 'Modalidad', 'Agendados', 'Realizados', 'No realizados', 'Pendientes', 'Doppler realizados'], tablaEq, '#0E7490', true);
  var tablaTipos = [['Tipo de estudio', 'Realizados', 'Agendados']].concat(tipos.map(function (t) { return [t.nombre, t.realizados, t.total]; }));
  hEq.getRange(1, 10, tablaTipos.length, 3).setValues(tablaTipos);
  estiloTabla_(hEq.getRange(1, 10, tablaTipos.length, 3), '#14B8A6');
  hEq.autoResizeColumns(10, 3);
  hojaDetalle_(ss, 'Estudios realizados', ['Estudio', 'Modalidad', 'Realizados', 'Agendados'],
    Object.keys(estudios).sort(function (a, b) { return estudios[b].hechos - estudios[a].hechos || a.localeCompare(b); })
      .map(function (n) { return [n, estudios[n].modalidad, estudios[n].hechos, estudios[n].total]; }), '#0E7490', true);

  // ── Traslados entre sedes ──
  var trasl = filas.filter(function (p) { return p.trDe && p.trA; }).map(function (p) {
    return [p.expediente, p.paciente, p.estudio, p.equipo, nombreSede(p.trDe), nombreSede(p.trA), p.trArea, p.trMotivo, p.trJust,
      p.trPor, p.trHora, p.trRecibido || 'SIN CONFIRMAR', p.trRecibidoHora, p.estado === ESTADOS.ASISTIO ? 'Asistió' : p.estado === ESTADOS.AUSENTE ? 'No asistió' : 'Pendiente'];
  });
  hojaDetalle_(ss, 'Traslados', ['Expediente', 'Paciente', 'Estudio', 'Equipo', 'De', 'A', 'Área destino', 'Motivo', 'Justificación',
    'Trasladado por', 'Hora traslado', 'Recibido por', 'Hora recibido', 'Resultado'], trasl, '#7C3AED');

  SpreadsheetApp.flush();
  var id = ss.getId();
  try {
    var resp = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + id + '/export?format=xlsx', {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
      muteHttpExceptions: true
    });
    if (resp.getResponseCode() !== 200) {
      return { exito: false, mensaje: 'No se pudo convertir el reporte a Excel (código ' + resp.getResponseCode() + ').' };
    }
    return {
      exito: true,
      nombreArchivo: nombre + '.xlsx',
      base64: Utilities.base64Encode(resp.getBlob().getBytes()),
      mensaje: 'Reporte generado: ' + nombre
    };
  } finally {
    // La hoja temporal ya no hace falta: el Excel se guarda en la PC.
    try { DriveApp.getFileById(id).setTrashed(true); } catch (err) { console.warn('No se pudo limpiar la hoja temporal: ' + err); }
  }
}

function hojaDetalle_(ss, nombre, columnas, datos, color, numerico) {
  var h = ss.insertSheet(nombre);
  h.getRange(1, 1, 1, columnas.length).setValues([columnas]);
  if (datos.length) {
    var rango = h.getRange(2, 1, datos.length, columnas.length);
    if (!numerico) rango.setNumberFormat('@'); // texto: expedientes y horas tal cual
    rango.setValues(datos);
  }
  else h.getRange(2, 1).setValue('Sin registros').setFontStyle('italic').setFontColor('#94A3B8');
  estiloTabla_(h.getRange(1, 1, Math.max(datos.length, 1) + 1, columnas.length), color);
  h.setFrozenRows(1);
  h.autoResizeColumns(1, columnas.length);
  return h;
}

// Tipos de estudio que se cuentan aparte en "Uso de equipos" (mismo orden que en Modulos.html).
var TIPOS_ESTUDIO = [
  ['Doppler', /DOPPLER/],
  ['Con contraste', /CONTRAST|GADOLINIO/],
  ['Portátil', /PORTATIL/],
  ['Angiografía / Angio', /ANGIO/],
  ['Biopsia / guiado', /BIOPSIA|GUIAD|PUNCION|PAAF|DRENAJE/],
  ['Obstétrico', /OBSTETRIC|FETAL|GESTA|EMBARAZ/]
];

function estiloTabla_(rango, color) {
  rango.setBorder(true, true, true, true, true, true, '#CBD5E1', SpreadsheetApp.BorderStyle.SOLID);
  rango.offset(0, 0, 1).setBackground(color).setFontColor('#FFFFFF').setFontWeight('bold');
  if (rango.getNumRows() > 1) rango.offset(1, 0, rango.getNumRows() - 1).applyRowBanding(SpreadsheetApp.BandingTheme.LIGHT_GREY, false, false);
}

// ─────────────────────────────────────────────────────────────────────────────
//  ACCESOS (códigos asignados por el supervisor)
//  - Cada persona entra con su código; el servidor responde con un "token" de
//    sesión que vive en CacheService y se renueva con cada uso.
//  - Todas las funciones de arriba exigen ese token; las de supervisor exigen
//    además el rol Supervisor.
// ─────────────────────────────────────────────────────────────────────────────

/** ¿Ya existe algún supervisor? (si no, el panel ofrece crear el primero). */
function estadoAccesos() {
  asegurarHojas_();
  return { haySupervisores: accesos_().some(function (a) { return a.rol === ROLES.SUPERVISOR && a.activo; }) };
}

/** Solo funciona mientras no exista ningún supervisor activo. */
function crearPrimerSupervisor(codigo, nombre) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (estadoAccesos().haySupervisores) return { exito: false, mensaje: 'Ya existe un supervisor. Ingresa con tu código.' };
    var error = validarNuevoAcceso_(codigo, nombre);
    if (error) return { exito: false, mensaje: error };
    agregarAcceso_(codigo, nombre, ROLES.SUPERVISOR, 'Configuración inicial');
  } finally {
    lock.releaseLock();
  }
  return iniciarSesion(codigo, ROLES.SUPERVISOR);
}

/**
 * Valida un código. rolRequerido = 'Supervisor' para el panel de supervisores;
 * en la vista de técnicos entra cualquier código activo.
 */
function iniciarSesion(codigo, rolRequerido) {
  var cod = normalizarCodigo_(codigo);
  var acceso = cod && accesos_().filter(function (a) { return a.codigo === cod; })[0];
  if (!acceso || !acceso.activo || (rolRequerido === ROLES.SUPERVISOR && acceso.rol !== ROLES.SUPERVISOR)) {
    Utilities.sleep(1200); // frena a quien intente adivinar códigos
    if (acceso && acceso.activo && rolRequerido === ROLES.SUPERVISOR) return { exito: false, mensaje: 'Ese código no tiene permiso de supervisor.' };
    return { exito: false, mensaje: 'Código incorrecto o desactivado.' };
  }
  var token = Utilities.getUuid().replace(/-/g, '');
  var datos = JSON.stringify({ codigo: acceso.codigo, nombre: acceso.nombre, rol: acceso.rol });
  CacheService.getScriptCache().put('ses_' + token, datos, CONFIG.HORAS_SESION * 3600);
  try { hojaAccesos_().getRange(acceso.fila, A.ULTIMO + 1).setValue(fechaTexto_(new Date(), 'yyyy-MM-dd HH:mm')); } catch (e) {}
  return { exito: true, token: token, nombre: acceso.nombre, rol: acceso.rol, codigo: acceso.codigo, permisos: permisosDe_(acceso) };
}

/** Permisos vigentes de quien llama (el técnico los consulta cuando el supervisor mueve un switch). */
function misPermisos(token) {
  var s = sesion_(token);
  if (s.rol === ROLES.SUPERVISOR) return { reporte: true, carga: true };
  var p = codigosActivos_()[s.codigo] || {};
  return { reporte: !!p.reporte, carga: !!p.carga };
}

/** Switch del supervisor: enciende o apaga un permiso a un técnico. */
function cambiarPermisoAcceso(token, codigo, permiso, valor) {
  sesion_(token, ROLES.SUPERVISOR);
  if (!PERMISOS[permiso]) return { exito: false, mensaje: 'Permiso desconocido.' };
  var a = buscarAcceso_(codigo);
  if (!a) return { exito: false, mensaje: 'El código no existe.' };
  if (a.rol === ROLES.SUPERVISOR) return { exito: false, mensaje: 'Los supervisores ya tienen todos los permisos.' };
  hojaAccesos_().getRange(a.fila, PERMISOS[permiso].columna + 1).setValue(valor ? 'Sí' : 'No');
  CacheService.getScriptCache().remove(CLAVE_CACHE_ACCESOS);
  return {
    exito: true,
    mensaje: PERMISOS[permiso].nombre + (valor ? ' activado para ' : ' desactivado para ') + a.nombre
  };
}

function permisosDe_(a) {
  if (a.rol === ROLES.SUPERVISOR) return { reporte: true, carga: true };
  return { reporte: !!a.puedeReporte, carga: !!a.puedeCarga };
}

/**
 * Como sesion_(), pero además exige un permiso. Los supervisores siempre pasan;
 * a los técnicos se les revisa el switch en ese momento (si el supervisor lo
 * apaga, la siguiente acción ya se rechaza).
 */
function exigirPermiso_(token, permiso) {
  var s = sesion_(token);
  if (s.rol === ROLES.SUPERVISOR) return s;
  var p = codigosActivos_()[s.codigo];
  var todos = [].concat(permiso).every(function (k) { return p && p[k]; }); // uno o varios permisos
  if (!todos) throw new Error('SIN_PERMISO');
  return s;
}

function cerrarSesion(token) {
  if (token) CacheService.getScriptCache().remove('ses_' + token);
  return true;
}

/** Lista de códigos (solo supervisores). */
function listarAccesos(token) {
  sesion_(token, ROLES.SUPERVISOR);
  return accesos_().map(function (a) { delete a.fila; return a; });
}

function crearAcceso(token, codigo, nombre, rol) {
  var yo = sesion_(token, ROLES.SUPERVISOR);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var error = validarNuevoAcceso_(codigo, nombre);
    if (error) return { exito: false, mensaje: error };
    agregarAcceso_(codigo, nombre, rol === ROLES.SUPERVISOR ? ROLES.SUPERVISOR : ROLES.TECNICO, yo.nombre);
    return { exito: true, mensaje: 'Código asignado a ' + limpiar_(nombre).toUpperCase() + '.' };
  } finally {
    lock.releaseLock();
  }
}

function cambiarEstadoAcceso(token, codigo, activo) {
  var yo = sesion_(token, ROLES.SUPERVISOR);
  var a = buscarAcceso_(codigo);
  if (!a) return { exito: false, mensaje: 'El código no existe.' };
  if (!activo && a.codigo === yo.codigo) return { exito: false, mensaje: 'No puedes desactivar tu propio código.' };
  if (!activo && esUltimoSupervisor_(a)) return { exito: false, mensaje: 'Debe quedar al menos un supervisor activo.' };
  hojaAccesos_().getRange(a.fila, A.ACTIVO + 1).setValue(activo ? 'Sí' : 'No');
  CacheService.getScriptCache().remove(CLAVE_CACHE_ACCESOS);
  return { exito: true, mensaje: (activo ? 'Activado: ' : 'Desactivado: ') + a.nombre };
}

function eliminarAcceso(token, codigo) {
  var yo = sesion_(token, ROLES.SUPERVISOR);
  var a = buscarAcceso_(codigo);
  if (!a) return { exito: false, mensaje: 'El código no existe.' };
  if (a.codigo === yo.codigo) return { exito: false, mensaje: 'No puedes eliminar tu propio código.' };
  if (esUltimoSupervisor_(a)) return { exito: false, mensaje: 'Debe quedar al menos un supervisor activo.' };
  hojaAccesos_().deleteRow(a.fila);
  CacheService.getScriptCache().remove(CLAVE_CACHE_ACCESOS);
  return { exito: true, mensaje: 'Código eliminado: ' + a.nombre };
}

/**
 * Verifica el token. Lanza un error si la sesión venció, si el código fue
 * desactivado/eliminado o si falta el rol requerido. Renueva la sesión.
 */
function sesion_(token, rolRequerido) {
  var cache = CacheService.getScriptCache();
  var datos = token ? cache.get('ses_' + token) : null;
  if (!datos) throw new Error('SESION_VENCIDA');
  var s = JSON.parse(datos);
  if (!codigosActivos_()[s.codigo]) { cache.remove('ses_' + token); throw new Error('SESION_VENCIDA'); }
  if (rolRequerido === ROLES.SUPERVISOR && s.rol !== ROLES.SUPERVISOR) throw new Error('SIN_PERMISO');
  cache.put('ses_' + token, datos, CONFIG.HORAS_SESION * 3600);
  return s;
}

/**
 * Mapa de códigos activos con sus permisos: { CODIGO: {reporte, carga} }.
 * En caché 10 minutos; se borra al cambiar un código o un switch.
 */
var CLAVE_CACHE_ACCESOS = 'accesos_activos_v2';
function codigosActivos_() {
  var cache = CacheService.getScriptCache();
  var guardado = cache.get(CLAVE_CACHE_ACCESOS);
  if (guardado) return JSON.parse(guardado);
  var mapa = {};
  accesos_().forEach(function (a) { if (a.activo) mapa[a.codigo] = permisosDe_(a); });
  cache.put(CLAVE_CACHE_ACCESOS, JSON.stringify(mapa), 600);
  return mapa;
}

function hojaAccesos_() {
  asegurarHojas_();
  return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CONFIG.HOJA_ACCESOS);
}

function accesos_() {
  var hoja = hojaAccesos_();
  return leerFilas_(hoja, ENCABEZADOS_ACCESOS.length).map(function (f, i) {
    return {
      fila: i + 2,
      codigo: normalizarCodigo_(f[A.CODIGO]),
      nombre: limpiar_(f[A.NOMBRE]),
      rol: f[A.ROL] === ROLES.SUPERVISOR ? ROLES.SUPERVISOR : ROLES.TECNICO,
      activo: limpiar_(f[A.ACTIVO]).toLowerCase() !== 'no',
      creado: valorTexto_(f[A.CREADO], 'yyyy-MM-dd HH:mm'),
      creadoPor: limpiar_(f[A.CREADO_POR]),
      ultimoAcceso: valorTexto_(f[A.ULTIMO], 'yyyy-MM-dd HH:mm'),
      puedeReporte: esSi_(f[A.REPORTE]),
      puedeCarga: esSi_(f[A.CARGA])
    };
  }).filter(function (a) { return a.codigo; });
}

function buscarAcceso_(codigo) {
  var cod = normalizarCodigo_(codigo);
  return accesos_().filter(function (a) { return a.codigo === cod; })[0] || null;
}

function esUltimoSupervisor_(a) {
  return a.rol === ROLES.SUPERVISOR && accesos_().filter(function (x) { return x.rol === ROLES.SUPERVISOR && x.activo; }).length <= 1;
}

function validarNuevoAcceso_(codigo, nombre) {
  var cod = normalizarCodigo_(codigo);
  if (!/^[A-Z0-9]{4,12}$/.test(cod)) return 'El código debe tener de 4 a 12 letras o números, sin espacios.';
  if (limpiar_(nombre).length < 3) return 'Escribe el nombre completo del técnico.';
  if (buscarAcceso_(cod)) return 'Ese código ya está asignado. Elige otro.';
  return '';
}

function agregarAcceso_(codigo, nombre, rol, creadoPor) {
  var hoja = hojaAccesos_();
  hoja.getRange(hoja.getLastRow() + 1, 1, 1, ENCABEZADOS_ACCESOS.length).setValues([[
    normalizarCodigo_(codigo), limpiar_(nombre).toUpperCase(), rol, 'Sí',
    fechaTexto_(new Date(), 'yyyy-MM-dd HH:mm'), creadoPor || '', '', 'No', 'No'
  ]]);
  CacheService.getScriptCache().remove(CLAVE_CACHE_ACCESOS);
}

function normalizarCodigo_(c) { return limpiar_(c).toUpperCase().replace(/\s+/g, ''); }

/** "Sí", "si", "SI", true → true. Vacío o "No" → false (los permisos nacen apagados). */
function esSi_(v) { return v === true || /^s[ií]$/i.test(limpiar_(v)); }

// ─────────────────────────────────────────────────────────────────────────────
//  UTILIDADES
// ─────────────────────────────────────────────────────────────────────────────

function limpiar_(v) { return v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim(); }

function quitarAcentos_(s) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }

function fechaTexto_(fecha, formato) {
  return Utilities.formatDate(fecha, CONFIG.ZONA_HORARIA || Session.getScriptTimeZone(), formato);
}

function valorTexto_(v, formato) {
  if (v instanceof Date) return fechaTexto_(v, formato);
  return limpiar_(v);
}
