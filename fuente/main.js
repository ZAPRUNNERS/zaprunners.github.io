// ZAP Runners: la app del equipo, con cuentas (Google o mail) y panel para la coach.
import { initializeApp } from 'firebase/app';
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  getRedirectResult, signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut
} from 'firebase/auth';
import {
  initializeFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, deleteDoc,
  onSnapshot, collection, query, where, serverTimestamp, updateDoc, getDocs, limit
} from 'firebase/firestore';

const $ = s => document.querySelector(s);
// Si algo falla, mostramos un cartel con el error para poder mandar captura.
function mostrarError(msg) {
  let el = document.getElementById('error-app');
  if (!el) { el = document.createElement('div'); el.id = 'error-app'; el.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(12px + env(safe-area-inset-top,0px));z-index:99;background:#ff8a7a;color:#111;padding:12px 14px;border-radius:12px;font:600 13px system-ui,sans-serif'; document.body.appendChild(el); el.onclick = () => el.remove(); }
  el.textContent = 'Error: ' + String(msg).slice(0, 220) + ' (tocá para cerrar y mandale captura a Germán)';
}
// "Script error." viene de scripts de otros sitios (Google) y no afecta a la app: no se muestra.
addEventListener('error', e => { if (!e.filename || !e.filename.startsWith(location.origin) || /^Script error/.test(e.message)) return; mostrarError(e.message); });
addEventListener('unhandledrejection', e => { const m = (e.reason && (e.reason.code || e.reason.message)) || e.reason; if (/popup-closed|cancelled-popup|network-request-failed/.test(String(m))) return; mostrarError(m); });
const CFG = window.ZAP_CONFIG || {};
const EMU = new URLSearchParams(location.search).has('emu');
const TZ = 'America/Argentina/Jujuy';
const DIAS_ENTRENO = [1, 2, 4];   // lunes, martes, jueves
const HORA = 20, DURA_MIN = 90;
const NOMBRES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const app = initializeApp(CFG.firebase || {});
const auth = getAuth(app);
auth.languageCode = 'es';
// Sin caché en el celu: con varias pestañas abiertas (cada link de WhatsApp abre una) la caché de Safari puede trabar la app.
const db = initializeFirestore(app, {});
if (EMU) {
  connectAuthEmulator(auth, `http://${location.hostname}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, location.hostname, 8080);
}

const BASE = {
  aviso: '', semana: '', plan: [], cuota: '$35.000', cuota_aclaracion: 'por mes',
  promo_enero: '', promo_enero_hasta: '', link_mercadopago: '',
  whatsapp: '5493885705239', instagram: 'zap.runners', facebook: '', strava: '',
  lugar: 'Pista de atletismo de Palpalá, junto a la cancha de hockey, en las tribunitas.',
  mapa: 'https://maps.app.goo.gl/bwqkvwa8uszUjLry7'
};
// Lo de datos.json pisa lo de BASE; lo que Fabi guarda desde su panel pisa a datos.json.
let JSON_ = {}, REMOTO = {}, D = { ...BASE };
const recomponer = () => { D = { ...BASE, ...JSON_, ...REMOTO }; pintarDatos(); };
let yo = null;          // usuario de Firebase
let perfil = null;      // { nombre, email }
let esAdmin = false;
let subs = [];          // escuchas activas, para cortarlas al salir
const cortar = () => { subs.forEach(f => f()); subs = []; };

// ---------- fechas en hora de Jujuy ----------
function ahora() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const dia = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { dia, min: (+p.hour) * 60 + (+p.minute), fecha: `${p.year}-${p.month}-${p.day}` };
}
function sumarDias(fecha, n) {
  const d = new Date(fecha + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function proximo() {
  const a = ahora(), ini = HORA * 60;
  for (let i = 0; i < 8; i++) {
    const d = (a.dia + i) % 7;
    if (!DIAS_ENTRENO.includes(d)) continue;
    if (i === 0) {
      if (a.min < ini) return { d, i, falta: ini - a.min, fecha: a.fecha };
      if (a.min < ini + DURA_MIN) return { d, i, ahora: true, fecha: a.fecha };
      continue;
    }
    return { d, i, falta: i * 1440 + ini - a.min, fecha: sumarDias(a.fecha, i) };
  }
}
function textoFalta(m) {
  if (m < 60) return `Faltan ${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 24) return `Faltan ${h} h${r ? ` ${r} min` : ''}`;
  const dias = Math.round(m / 1440);
  return `Faltan ${dias} día${dias > 1 ? 's' : ''}`;
}
// Semanas: se identifican por la fecha del lunes (AAAA-MM-DD).
const DIAS_PLAN = [['Lunes', 0], ['Martes', 1], ['Jueves', 3]];
function lunesDe(fecha) { const d = new Date(fecha + 'T12:00:00Z'); return sumarDias(fecha, -((d.getUTCDay() + 6) % 7)); }
// De viernes a domingo, la semana que importa es la que viene.
function semanaActual() { const a = ahora(); return [5, 6, 0].includes(a.dia) ? sumarDias(lunesDe(a.fecha), 7) : lunesDe(a.fecha); }
const diaMes = f => `${+f.slice(8, 10)}/${+f.slice(5, 7)}`;
function tituloSemana(l) {
  const j = sumarDias(l, 3), m1 = MESES[+l.slice(5, 7) - 1], m2 = MESES[+j.slice(5, 7) - 1];
  return m1 === m2 ? `Semana del ${+l.slice(8, 10)} al ${+j.slice(8, 10)} de ${m1}` : `Semana del ${+l.slice(8, 10)} de ${m1} al ${+j.slice(8, 10)} de ${m2}`;
}
function nombreSemana(l) {
  const k = Math.round((new Date(l + 'T12:00:00Z') - new Date(lunesDe(ahora().fecha) + 'T12:00:00Z')) / 6048e5);
  return k === 0 ? 'Esta semana' : k === 1 ? 'Próxima semana' : k === -1 ? 'Semana pasada' : `En ${k} semanas`;
}
const planDe = l => (D.semanas && D.semanas[l]) || null;
const cuandoTxt = p => p.i === 0 ? 'hoy' : p.i === 1 ? 'mañana' : `el ${NOMBRES[p.d].toLowerCase()}`;

// ---------- utilidades ----------
const wa = txt => `https://wa.me/${D.whatsapp}?text=${encodeURIComponent(txt)}`;
const nombre = () => (perfil && perfil.nombre) || '';
// Saludo arriba a la derecha según la hora de Jujuy: buen día / buenas tardes / buenas noches + nombre.
function pintarSaludo() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  const s = h >= 6 && h < 12 ? 'Buen día' : h >= 12 && h < 20 ? 'Buenas tardes' : 'Buenas noches';
  const n = nombre().trim().split(/\s+/)[0] || '';
  $('#saludo').textContent = n ? s + ', ' + n : s;
}
setInterval(pintarSaludo, 60000); pintarSaludo();
function toast(t) {
  const el = $('#toast'); el.textContent = t; el.classList.add('ver');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('ver'), 2400);
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function fallo(e) { console.error(e); toast(navigator.onLine ? 'No se pudo guardar. Probá de nuevo.' : 'Sin señal. Se guarda cuando vuelva.'); }

// ---------- login ----------
let modoCrear = false;
function errorLogin(e) {
  const m = {
    'auth/invalid-email': 'Ese mail no parece válido.',
    'auth/missing-password': 'Escribí una contraseña.',
    'auth/weak-password': 'La contraseña tiene que tener al menos 6 letras o números.',
    'auth/email-already-in-use': 'Ese mail ya tiene cuenta. Tocá “Ya tengo cuenta” y entrá.',
    'auth/invalid-credential': 'El mail o la contraseña no coinciden.',
    'auth/wrong-password': 'El mail o la contraseña no coinciden.',
    'auth/user-not-found': 'No hay una cuenta con ese mail. Creala con “Es mi primera vez”.',
    'auth/too-many-requests': 'Muchos intentos. Esperá unos minutos.',
    'auth/network-request-failed': 'No hay conexión. Revisá la señal.',
    'auth/popup-closed-by-user': '',
    'auth/cancelled-popup-request': ''
  }[e && e.code];
  $('#login-error').textContent = m === undefined ? 'No se pudo entrar. Probá de nuevo.' : m;
  if (m === undefined) console.error(e);
}
function pintarModo() {
  $('#login-tit').textContent = modoCrear ? 'Creá tu cuenta' : 'Entrá al equipo';
  $('#btn-mail').textContent = modoCrear ? 'Crear cuenta' : 'Entrar';
  $('#btn-modo').textContent = modoCrear ? 'Ya tengo cuenta' : 'Es mi primera vez: crear cuenta';
  $('#in-pass').autocomplete = modoCrear ? 'new-password' : 'current-password';
  $('#btn-olvide').classList.toggle('oculto', modoCrear);
  $('#login-error').textContent = '';
}
$('#btn-modo').addEventListener('click', () => { modoCrear = !modoCrear; pintarModo(); });
// El mail queda guardado en el celu para no tener que escribirlo de nuevo.
try { const m = localStorage.getItem('zap_mail'); if (m) $('#in-mail').value = m; } catch (e) {}
$('#form-mail').addEventListener('submit', async e => {
  e.preventDefault();
  const mail = $('#in-mail').value.trim(), pass = $('#in-pass').value;
  try { localStorage.setItem('zap_mail', mail); } catch (e) {}
  $('#login-error').textContent = '';
  $('#btn-mail').disabled = true;
  try {
    if (modoCrear) await createUserWithEmailAndPassword(auth, mail, pass);
    else await signInWithEmailAndPassword(auth, mail, pass);
  } catch (err) { errorLogin(err); }
  $('#btn-mail').disabled = false;
});
$('#btn-olvide').addEventListener('click', async () => {
  const mail = $('#in-mail').value.trim();
  if (!mail) { $('#login-error').textContent = 'Escribí tu mail arriba y tocá de nuevo.'; $('#in-mail').focus(); return; }
  try { await sendPasswordResetEmail(auth, mail); $('#login-error').textContent = ''; toast('Te mandamos un mail para cambiarla'); }
  catch (err) { errorLogin(err); }
});
$('#btn-google').addEventListener('click', async () => {
  $('#login-error').textContent = '';
  const prov = new GoogleAuthProvider();
  prov.setCustomParameters({ prompt: 'select_account' });
  // Si la app está publicada en el mismo dominio que Firebase, la redirección es lo más confiable en celulares.
  const mismoDominio = CFG.firebase && location.hostname === CFG.firebase.authDomain;
  try {
    if (mismoDominio) await signInWithRedirect(auth, prov);
    else await signInWithPopup(auth, prov);
  } catch (err) { errorLogin(err); }
});
getRedirectResult(auth).catch(errorLogin);
$('#btn-salir').addEventListener('click', () => signOut(auth));

// ---------- nombre ----------
function pedirNombre(obligatorio) {
  const hoja = $('#hoja-nombre'), inp = $('#in-nombre');
  inp.value = nombre() || (yo && yo.displayName ? yo.displayName.split(' ')[0] : '');
  hoja.dataset.obligatorio = obligatorio ? '1' : '';
  hoja.classList.add('ver');
  setTimeout(() => inp.focus(), 60);
}
$('#btn-guardar-nombre').addEventListener('click', async () => {
  const n = $('#in-nombre').value.trim().slice(0, 40);
  if (!n) { $('#in-nombre').focus(); return; }
  perfil = { ...(perfil || {}), nombre: n, email: (yo.email || '').toLowerCase() };
  pintarSaludo();
  $('#hoja-nombre').classList.remove('ver');
  pintarYo();
  try { await setDoc(doc(db, 'usuarios', yo.uid), { nombre: n, email: perfil.email, creado: perfil.creado || serverTimestamp() }); }
  catch (e) { fallo(e); }
});
$('#hoja-nombre').addEventListener('click', e => {
  if (e.target.id === 'hoja-nombre' && !e.currentTarget.dataset.obligatorio) e.currentTarget.classList.remove('ver');
});
$('#btn-nombre').addEventListener('click', () => pedirNombre(false));

// ---------- inicio: próximo entreno y "voy" ----------
let voyAnotado = false;
function pintarProximo() {
  const p = proximo(), a = ahora();
  $('#prox-etq').textContent = p.ahora ? 'Ahora mismo' : 'Próximo entreno';
  $('#prox-dia').textContent = p.i === 0 ? 'Hoy' : p.i === 1 ? 'Mañana' : NOMBRES[p.d];
  $('#prox-falta').textContent = p.ahora ? '¡Estamos entrenando en la pista!' : textoFalta(p.falta) + (p.i > 1 ? '' : ` · ${NOMBRES[p.d]}`);
  document.querySelectorAll('.dia').forEach(el => el.classList.toggle('hoy', +el.dataset.d === a.dia));
}
function pintarVoy() {
  const b = $('#btn-voy');
  b.lastChild.textContent = voyAnotado ? ' Anotado ✓' : ' Voy al entreno';
  $('#voy-estado').textContent = voyAnotado ? `Fabi ya sabe que vas ${cuandoTxt(proximo())}. Si no podés, tocá de nuevo para bajarte.` : '';
}
let voyFecha = null;
function escucharVoy() {
  const f = proximo().fecha;
  if (!yo || f === voyFecha) return;
  voyFecha = f;
  if (escucharVoy.off) escucharVoy.off();
  escucharVoy.off = onSnapshot(doc(db, 'registros', `${f}_voy_${yo.uid}`), s => { voyAnotado = s.exists(); pintarVoy(); }, () => {});
  subs.push(escucharVoy.off);
}
$('#btn-voy').addEventListener('click', async e => {
  e.preventDefault();
  if (!nombre()) return pedirNombre(true);
  const p = proximo(), ref = doc(db, 'registros', `${p.fecha}_voy_${yo.uid}`);
  voyAnotado = !voyAnotado; pintarVoy();
  try {
    if (voyAnotado) { await setDoc(ref, { uid: yo.uid, nombre: nombre(), tipo: 'voy', fecha: p.fecha, creado: serverTimestamp() }); toast(`¡Anotado para ${cuandoTxt(p)}! ⚡`); }
    else { await deleteDoc(ref); toast('Listo, te bajaste'); }
  } catch (err) { voyAnotado = !voyAnotado; pintarVoy(); fallo(err); }
});

// ---------- constancia ----------
let misFui = [];
$('#btn-fui').addEventListener('click', async () => {
  if (!nombre()) return pedirNombre(true);
  const f = ahora().fecha;
  if (misFui.includes(f)) { toast('Ya está sumado hoy ⚡'); return; }
  try {
    await setDoc(doc(db, 'registros', `${f}_fui_${yo.uid}`), { uid: yo.uid, nombre: nombre(), tipo: 'fui', fecha: f, creado: serverTimestamp() });
    toast('¡Sumado! Bien ahí ⚡');
  } catch (err) { fallo(err); }
});
function pintarYo() {
  $('#hola').textContent = nombre() ? `Hola, ${nombre()}` : 'Hola';
  $('#pie-cuenta').textContent = yo ? `Entraste como ${yo.email || 'invitado'}` : '';
  const hoy = ahora().fecha;
  $('#st-mes').textContent = misFui.filter(f => f.slice(0, 7) === hoy.slice(0, 7)).length;
  $('#st-total').textContent = misFui.length;
  const base = new Date(hoy + 'T12:00:00Z');
  const lunes = new Date(base); lunes.setUTCDate(base.getUTCDate() - ((base.getUTCDay() + 6) % 7));
  const cont = $('#semanas'); cont.innerHTML = '';
  for (let s = 7; s >= 0; s--) {
    const ini = new Date(lunes); ini.setUTCDate(lunes.getUTCDate() - s * 7);
    const fin = new Date(ini); fin.setUTCDate(ini.getUTCDate() + 7);
    const k = misFui.filter(f => { const d = new Date(f + 'T12:00:00Z'); return d >= ini && d < fin; }).length;
    const sp = document.createElement('span');
    if (k >= 3) sp.className = 'on'; else if (k > 0) sp.className = 'medio';
    sp.title = `${k} entreno${k === 1 ? '' : 's'}`;
    cont.appendChild(sp);
  }
}

// ---------- cuota ----------
let miPago = null;
const mesActual = () => ahora().fecha.slice(0, 7);
const nombreMes = m => MESES[+m.slice(5, 7) - 1];
function pintarPago() {
  const b = $('#btn-pague'), e = $('#pago-estado'), mes = nombreMes(mesActual());
  b.classList.toggle('oculto', !!miPago);
  e.textContent = !miPago ? '' : miPago.estado === 'confirmado' ? `✓ Cuota de ${mes} confirmada por Fabi. ¡Gracias!` : `Le avisaste a Fabi que pagaste ${mes}. Falta que lo confirme.`;
}
$('#btn-pague').addEventListener('click', async () => {
  if (!nombre()) return pedirNombre(true);
  const mes = mesActual();
  try {
    await setDoc(doc(db, 'pagos', `${mes}_${yo.uid}`), { uid: yo.uid, nombre: nombre(), mes, estado: 'avisado', avisado: serverTimestamp() });
    toast('Listo, Fabi ya lo ve en su panel');
  } catch (err) { fallo(err); }
});

// ---------- plan (lo ve el corredor) ----------
let semVer = null;
function botonesSemana(cont, sel, lista, alElegir) {
  cont.innerHTML = lista.map(l => `<button type="button" data-l="${l}" aria-pressed="${l === sel}">${nombreSemana(l)}${planDe(l) && planDe(l).length ? '<span class="punto"></span>' : ''}<small>${diaMes(l)} al ${diaMes(sumarDias(l, 3))}</small></button>`).join('');
  cont.onclick = e => { const b = e.target.closest('button[data-l]'); if (b) alElegir(b.dataset.l); };
}
function pintarPlan() {
  const base = semanaActual();
  if (!semVer) semVer = base;
  // El corredor ve esta semana y las que Fabi ya dejó cargadas (hasta 4 adelante).
  const lista = [0, 1, 2, 3].map(k => sumarDias(base, 7 * k)).filter((l, i) => i === 0 || (planDe(l) && planDe(l).length));
  if (!lista.includes(semVer)) semVer = base;
  botonesSemana($('#semsel'), semVer, lista, l => { semVer = l; pintarPlan(); });
  $('#semsel').classList.toggle('oculto', lista.length < 2);
  $('#semana').textContent = tituloSemana(semVer);
  const hoy = ahora().fecha, plan = $('#plan'); plan.innerHTML = '';
  const dias = planDe(semVer) || (semVer === base && !D.semanas && D.plan && D.plan.length ? D.plan : []);
  if (!dias.length) { plan.innerHTML = '<div class="card"><p style="margin:0;color:#cfcfcb">Fabi todavía no cargó el plan de esta semana. Mientras tanto, ¡nos vemos en la pista a las 20:00! ⚡</p></div>'; return; }
  dias.forEach(p => {
    const off = (DIAS_PLAN.find(d => d[0] === p.dia) || [0, 0])[1], fecha = sumarDias(semVer, off), esHoy = fecha === hoy;
    const c = document.createElement('div'); c.className = 'card';
    c.innerHTML = `<div class="plan-dia${esHoy ? ' hoy' : ''}"><div class="etiqueta"></div><h3></h3><p></p></div>`;
    c.querySelector('.etiqueta').textContent = `${p.dia} ${diaMes(fecha)} · 20:00`;
    if (esHoy) c.querySelector('.etiqueta').insertAdjacentHTML('beforeend', '<span class="chip">Hoy</span>');
    c.querySelector('h3').textContent = p.titulo || '';
    c.querySelector('p').textContent = p.detalle || '';
    plan.appendChild(c);
  });
}

// ---------- datos (plan, aviso, cuota) ----------
function pintarDatos() {
  const a = ahora();
  $('#aviso').textContent = D.aviso;
  $('#card-aviso').classList.toggle('oculto', !D.aviso);
  $('#lugar').textContent = D.lugar;
  $('#btn-mapa').href = D.mapa;
  pintarPlan();
  $('#cuota').textContent = D.cuota;
  $('#cuota-acl').textContent = D.cuota_aclaracion;
  const pagar = $('#btn-pagar');
  if (D.link_mercadopago) { pagar.href = D.link_mercadopago; pagar.textContent = 'Pagar con Mercado Pago'; }
  else { pagar.href = wa(`Hola Fabi! Soy ${nombre()}. ¿Me pasás los datos para pagar la cuota?`); pagar.textContent = 'Pedir datos para pagar'; }
  const vigente = D.promo_enero && (!D.promo_enero_hasta || a.fecha <= D.promo_enero_hasta);
  $('#card-enero').classList.toggle('oculto', !vigente);
  $('#promo-enero').textContent = D.promo_enero;
  const st = $('#btn-strava');
  st.classList.toggle('oculto', !D.strava);
  if (D.strava) st.href = D.strava;
  $('#strava-sin-link').classList.toggle('oculto', !!D.strava);
  const links = [
    { t: 'WhatsApp de Fabi', s: 'Consultas y avisos', u: `https://wa.me/${D.whatsapp}`, i: '<path d="M4 20l1.3-4A8 8 0 1 1 8.4 19z"/>' },
    D.instagram && { t: 'Instagram', s: '@' + D.instagram, u: `https://instagram.com/${D.instagram}`, i: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".8" fill="currentColor"/>' },
    D.facebook && { t: 'Facebook', s: 'ZAP Runners', u: D.facebook, i: '<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v6h4v-6h3l1-4h-4V8z"/>' },
    D.strava && { t: 'Strava', s: 'Club ZAP Runners', u: D.strava, i: '<path d="M10 3l5 10h-3l-2-4-2 4H5zM14 15l2 4 2-4"/>' }
  ].filter(Boolean);
  $('#links').innerHTML = '<div class="etiqueta" style="margin-bottom:4px">Contacto</div>' + links.map(l =>
    `<a href="${esc(l.u)}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">${l.i}</svg><span>${esc(l.t)}<small>${esc(l.s)}</small></span></a>`).join('');
  if (esAdmin) llenarEditor();
}
fetch('datos.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : Promise.reject()).then(j => { JSON_ = j; recomponer(); }).catch(() => {});

// ---------- panel de la coach ----------
let panelEditando = false;
const P = { voy: [], fuiMes: [], pagos: [], usuarios: [] };
function escucharPanel() {
  const p = proximo(), mes = mesActual();
  $('#p-voy-tit').textContent = `Próximo entreno: ${p.i === 0 ? 'hoy' : p.i === 1 ? 'mañana' : NOMBRES[p.d].toLowerCase()}`;
  $('#p-mes-nom').textContent = nombreMes(mes);
  document.querySelectorAll('.p-mes-nom2').forEach(el => el.textContent = nombreMes(mes));
  const on = (q, k) => subs.push(onSnapshot(q, s => { P[k] = s.docs.map(d => ({ id: d.id, ...d.data() })); pintarPanel(); }, err => console.error(k, err)));
  on(query(collection(db, 'registros'), where('fecha', '==', p.fecha)), 'voy');
  on(query(collection(db, 'registros'), where('fecha', '>=', mes + '-01'), where('fecha', '<=', mes + '-31')), 'fuiMes');
  on(query(collection(db, 'pagos'), where('mes', '==', mes)), 'pagos');
  on(collection(db, 'usuarios'), 'usuarios');
}
function pintarPanel() {
  const voy = P.voy.filter(r => r.tipo === 'voy').sort((a, b) => a.nombre.localeCompare(b.nombre));
  $('#p-voy-n').textContent = voy.length;
  $('#p-voy').innerHTML = voy.length ? voy.map(r => `<li><span>${esc(r.nombre)}</span></li>`).join('') : '<li class="vacio">Todavía nadie avisó.</li>';

  const corredores = P.usuarios.filter(u => u.id !== (yo && yo.uid));
  const cuenta = {};
  corredores.forEach(u => { cuenta[u.id] = { nombre: u.nombre || u.email || 'Sin nombre', n: 0 }; });
  P.fuiMes.filter(r => r.tipo === 'fui').forEach(r => { (cuenta[r.uid] = cuenta[r.uid] || { nombre: r.nombre, n: 0 }).n++; });
  const filas = Object.values(cuenta).sort((a, b) => b.n - a.n || a.nombre.localeCompare(b.nombre));
  $('#p-asist').innerHTML = filas.length ? filas.map(f => `<li><span>${esc(f.nombre)}</span><span class="n">${f.n}</span></li>`).join('') : '<li class="vacio">Sin datos todavía.</li>';

  const pagos = Object.fromEntries(P.pagos.map(p => [p.uid, p]));
  const gente = corredores.map(u => ({ uid: u.id, nombre: u.nombre || u.email || 'Sin nombre', pago: pagos[u.id] }))
    .sort((a, b) => (a.pago ? (a.pago.estado === 'confirmado' ? 2 : 0) : 1) - (b.pago ? (b.pago.estado === 'confirmado' ? 2 : 0) : 1) || a.nombre.localeCompare(b.nombre));
  $('#p-pagos-ok').textContent = P.pagos.filter(p => p.estado === 'confirmado').length;
  $('#p-pagos-tot').textContent = gente.length;
  $('#p-pagos').innerHTML = gente.map(g => {
    let der, nota = '';
    if (!g.pago) { nota = ' <span class="tag">Sin pagar</span>'; der = `<button class="mini gris" data-marcar="${esc(g.uid)}" data-nombre="${esc(g.nombre)}">Marcar pagó</button>`; }
    else if (g.pago.estado === 'confirmado') der = '<span class="tag ok">Pagó ✓</span>';
    else { nota = ' <span class="tag av">Avisó</span>'; der = `<button class="mini lima" data-confirmar="${esc(g.pago.id)}">Confirmar</button>`; }
    return `<li><span>${esc(g.nombre)}${nota}</span>${der}</li>`;
  }).join('') || '<li class="vacio">Todavía no hay corredores registrados.</li>';
}
$('#p-pagos').addEventListener('click', async e => {
  const c = e.target.closest('[data-confirmar]'), m = e.target.closest('[data-marcar]');
  try {
    if (c) await updateDoc(doc(db, 'pagos', c.dataset.confirmar), { estado: 'confirmado' });
    if (m) {
      const mes = mesActual();
      await setDoc(doc(db, 'pagos', `${mes}_${m.dataset.marcar}`), { uid: m.dataset.marcar, nombre: m.dataset.nombre, mes, estado: 'confirmado', avisado: serverTimestamp() });
    }
  } catch (err) { fallo(err); }
});
let semEdit = null, avisoEditando = false;
function llenarEditor() {
  if (!avisoEditando) $('#e-aviso').value = D.aviso || '';
  if (panelEditando) return;
  if (!semEdit) semEdit = semanaActual();
  const lista = [0, 1, 2, 3].map(k => sumarDias(semanaActual(), 7 * k));
  if (!lista.includes(semEdit)) semEdit = lista[0];
  botonesSemana($('#e-semsel'), semEdit, lista, l => {
    if (panelEditando && !confirmarCambio()) return;
    semEdit = l; panelEditando = false; llenarEditor();
  });
  const plan = planDe(semEdit) || [];
  $('#e-plan').innerHTML = DIAS_PLAN.map(([d, off], i) => {
    const p = plan.find(x => x.dia === d) || {};
    return `<label class="etiqueta" for="e-t${i}">${d} ${diaMes(sumarDias(semEdit, off))}</label>
      <input type="text" id="e-t${i}" placeholder="Título (ej. Pasadas)" value="${esc(p.titulo || '')}">
      <textarea id="e-d${i}" placeholder="Qué se hace">${esc(p.detalle || '')}</textarea>`;
  }).join('');
  $('#btn-guardar-plan').textContent = `Guardar ${nombreSemana(semEdit).toLowerCase()}`;
}
// Si cambia de semana sin guardar, avisamos con un cartel propio (sin ventanas del navegador).
let avisoCambio = 0;
function confirmarCambio() {
  if (Date.now() - avisoCambio < 4000) return true;
  avisoCambio = Date.now(); toast('No guardaste. Tocá de nuevo para descartar'); return false;
}
$('#e-aviso').addEventListener('input', () => { avisoEditando = true; });
$('#e-plan').addEventListener('input', () => { panelEditando = true; });
$('#btn-guardar-aviso').addEventListener('click', async () => {
  try {
    await setDoc(doc(db, 'config', 'app'), { aviso: $('#e-aviso').value.trim() }, { merge: true });
    avisoEditando = false; toast('Aviso guardado ⚡');
  } catch (err) { fallo(err); }
});
$('#btn-guardar-plan').addEventListener('click', async () => {
  const plan = DIAS_PLAN.map(([dia], i) => ({ dia, titulo: $('#e-t' + i).value.trim(), detalle: $('#e-d' + i).value.trim() })).filter(p => p.titulo || p.detalle);
  try {
    await setDoc(doc(db, 'config', 'app'), { semanas: { [semEdit]: plan } }, { merge: true });
    panelEditando = false;
    toast(`${nombreSemana(semEdit)}: guardada ⚡`);
  } catch (err) { fallo(err); }
});

// ---------- pestañas ----------
function ir(v) {
  if (v === 'fabi' && !esAdmin) v = 'inicio';
  document.querySelectorAll('.vista').forEach(s => s.classList.toggle('activa', s.id === 'v-' + v));
  document.querySelectorAll('nav button').forEach(b => { if (b.dataset.v === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  scrollTo({ top: 0 });
  if (location.hash !== '#' + v) history.replaceState(null, '', location.pathname + location.search + '#' + v);
}
document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => ir(b.dataset.v)));

// ---------- instalar ----------
const instalada = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const ua = navigator.userAgent;
const esIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const esSafari = esIOS && !/CriOS|FxiOS|EdgiOS|Instagram|FBAN|FBAV/.test(ua);
const noInstalar = () => { try { return localStorage.getItem('zap_no_instalar') === '1'; } catch (e) { return false; } };
let evInstalar = null;
if (!instalada && !noInstalar()) {
  if (esSafari) { $('#instalar-ios').classList.remove('oculto'); $('#instalar').classList.add('ver'); }
  else if (esIOS || /Instagram|FBAN|FBAV/.test(ua)) { $('#instalar-otro').classList.remove('oculto'); $('#instalar').classList.add('ver'); }
}
addEventListener('beforeinstallprompt', e => {
  e.preventDefault(); evInstalar = e;
  if (instalada || noInstalar()) return;
  $('#instalar-otro').classList.add('oculto');
  $('#instalar-android').classList.remove('oculto'); $('#instalar').classList.add('ver');
});
$('#btn-instalar').addEventListener('click', async () => {
  if (!evInstalar) return;
  evInstalar.prompt(); await evInstalar.userChoice; evInstalar = null;
  $('#instalar').classList.remove('ver');
});
addEventListener('appinstalled', () => $('#instalar').classList.remove('ver'));
$('#instalar-cerrar').addEventListener('click', () => { try { localStorage.setItem('zap_no_instalar', '1'); } catch (e) {} $('#instalar').classList.remove('ver'); });

// ---------- sesión ----------
onAuthStateChanged(auth, async user => {
  cortar(); voyFecha = null; misFui = []; miPago = null; perfil = null; esAdmin = false;
  document.body.classList.remove('cargando');
  if (!user) {
    yo = null;
    document.body.classList.add('sin-sesion');
    $('#nav-fabi').classList.add('oculto'); document.querySelector('nav').classList.remove('cinco');
    pintarModo();
    return;
  }
  yo = user;
  document.body.classList.remove('sin-sesion');
  // Es coach si las reglas de seguridad le dejan ver la lista de corredores (el mail de la coach vive solo en las reglas).
  try { await getDocs(query(collection(db, 'usuarios'), limit(1))); esAdmin = true; } catch (e) { esAdmin = false; }
  $('#nav-fabi').classList.toggle('oculto', !esAdmin);
  document.querySelector('nav').classList.toggle('cinco', esAdmin);

  try { const s = await getDoc(doc(db, 'usuarios', user.uid)); perfil = s.exists() ? s.data() : null; } catch (e) { perfil = null; }
  pintarSaludo();
  if (!nombre()) pedirNombre(true);
  pintarYo(); pintarDatos();

  subs.push(onSnapshot(doc(db, 'config', 'app'), s => {
    REMOTO = s.exists() ? s.data() : {}; recomponer();
  }, () => {}));
  subs.push(onSnapshot(query(collection(db, 'registros'), where('uid', '==', user.uid), where('tipo', '==', 'fui')), s => {
    misFui = s.docs.map(d => d.data().fecha); pintarYo();
  }, err => console.error('fui', err)));
  subs.push(onSnapshot(doc(db, 'pagos', `${mesActual()}_${user.uid}`), s => { miPago = s.exists() ? s.data() : null; pintarPago(); }, () => {}));
  escucharVoy();
  if (esAdmin) escucharPanel();
  const h = location.hash.slice(1);
  ir(['inicio', 'plan', 'cuota', 'yo', 'fabi'].includes(h) ? h : 'inicio');
});

// ---------- arranque ----------
pintarProximo(); pintarDatos();
setInterval(() => { pintarProximo(); escucharVoy(); }, 30000);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
