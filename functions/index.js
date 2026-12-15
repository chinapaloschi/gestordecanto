
/**
 * QR estático + PIN (últimos 4 DNI) — desde cero
 * Cloud Functions (Node 18+) — firebase-functions v5, firebase-admin v12
 *
 * Expuestos (callable):
 *  - listTodayClassesByPin({ appId, pin4 })
 *  - confirmAttendance({ appId, studentId, classId })
 *  - reindexPins({ appId })  // admin: reconstruye pinIndex a partir de students
 */
// API "1st gen" (v1). Desde firebase-functions 7 se importa desde /v1; el
// comportamiento de todas las funciones es el mismo de siempre.
const functions = require("firebase-functions/v1");
// firebase-admin 14 ya no trae la forma "admin.firestore()" / "admin.messaging()"
// que usa todo este archivo. Este adaptador la arma con la API nueva, así el
// resto del código queda igual.
const { initializeApp, getApp } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getMessaging } = require("firebase-admin/messaging");
const { getStorage } = require("firebase-admin/storage");
const { getAuth } = require("firebase-admin/auth");
const { v1: firestoreV1 } = require("@google-cloud/firestore");
const admin = {
  initializeApp, app: getApp,
  firestore: Object.assign(() => getFirestore(), { FieldValue, Timestamp, v1: firestoreV1 }),
  messaging: () => getMessaging(),
  storage: () => getStorage(),
  auth: () => getAuth(),
};
admin.initializeApp();

const TZ = "America/Argentina/Buenos_Aires";
// Emails de staff: única lista en functions/staff.json (la usa también la app).
const ALLOWED_EMAILS = new Set(require("./staff.json").emails);

function todayKey() {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year:"numeric", month:"2-digit", day:"2-digit" });
  return fmt.format(new Date()); // YYYY-MM-DD
}
// Ventana en la que un alumno puede marcar presente/ausente: desde una
// semana antes de la clase (ej. clase el jueves -> habilitado desde el
// viernes anterior) hasta el día mismo.
const ATTENDANCE_WINDOW_DAYS = 6;
function daysBetween(fromKey, toKey) {
  const a = new Date(fromKey + "T00:00:00Z");
  const b = new Date(toKey + "T00:00:00Z");
  return Math.round((b - a) / 86400000);
}
// Staff = claim "staff" (ver ensureStaffClaim) o email en la lista.
function isStaffContext(context) {
  const token = context && context.auth && context.auth.token;
  if (!token) return false;
  if (token.staff === true) return true;
  return ALLOWED_EMAILS.has(String(token.email || "").toLowerCase().trim());
}

// Para funciones onRequest (no callable): valida el ID token de Firebase que
// manda el cliente en "Authorization: Bearer <token>" y exige staff.
async function isStaffRequest(req) {
  const h = String(req.get("Authorization") || "");
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return false;
  try {
    const decoded = await admin.auth().verifyIdToken(m[1]);
    return isStaffContext({ auth: { token: decoded } });
  } catch (e) {
    return false;
  }
}

function assertC(cond, msg) {
  if (!cond) throw new functions.https.HttpsError("failed-precondition", msg);
}

// ---------------- 0) Migración a Custom Claims (staff) ----------------
// Antes "quién es staff" estaba copiado a mano en 5 lugares (firestore.rules,
// storage.rules, este archivo y AuthComponents.jsx) -- cambiar un acceso
// significaba acordarse de actualizar los 5. Esta función es el único lugar
// que todavía necesita conocer la lista de emails: la usa para otorgar un
// custom claim ("staff": true) al UID que corresponda. AuthGate la llama
// apenas loguea un email ya autorizado (chequeo existente, sin cambios), así
// que esto es 100% aditivo -- no cambia nada de lo que ya funciona. Una vez
// confirmado que los claims están puestos, firestore.rules/storage.rules
// pasan a leer el claim en vez del email (segunda etapa, aparte).
exports.ensureStaffClaim = functions.https.onCall(async (data, context) => {
  assertC(!!context.auth, "No autorizado.");
  const email = String(context.auth.token.email || "").toLowerCase().trim();
  if (!ALLOWED_EMAILS.has(email)) return { granted: false };

  const uid = context.auth.uid;
  const user = await admin.auth().getUser(uid);
  if (user.customClaims && user.customClaims.staff === true) {
    return { granted: true, alreadySet: true };
  }
  await admin.auth().setCustomUserClaims(uid, { ...(user.customClaims || {}), staff: true });
  return { granted: true, alreadySet: false };
});

// ---------------- 1) Listar clases de HOY por PIN (público) ----------------
exports.listTodayClassesByPin = functions.https.onCall(async (data, context) => {
  const appId = String(data?.appId || "");
  const pin4 = String(data?.pin4 || "").replace(/\D/g, "");
  assertC(appId.length > 0, "Falta appId.");
  assertC(pin4.length === 4, "PIN inválido.");

  const db = admin.firestore();
  const entriesRef = db.collection(`artifacts/${appId}/pinIndex/${pin4}/entries`);
  const entriesSnap = await entriesRef.get();
  if (entriesSnap.empty) return { dateKey: todayKey(), students: [] };

  const dateKey = todayKey();
  const students = [];
  for (const e of entriesSnap.docs) {
    const d = e.data() || {};
    const studentId = d.studentId || e.id;
    const studentName = d.studentName || d.name || d.fullName || "";
    const q = await db.collection(`artifacts/${appId}/scheduledClasses`)
      .where("studentId", "==", studentId)
      .where("classDate", "==", dateKey)
      .get();
    const classes = q.docs.map(s => ({ id: s.id, ...(s.data()||{}) }));
    students.push({ studentId, studentName, classes });
  }
  return { dateKey, students };
});

// ---------------- 2) Confirmar asistencia (público) ----------------
exports.confirmAttendance = functions.https.onCall(async (data, context) => {
  const appId = String(data?.appId || "");
  const studentId = String(data?.studentId || "");
  const classId = String(data?.classId || "");
  // "Ausente" viajaba directo del cliente (updateDoc) sin este mismo chequeo
  // de día -- un alumno podía, en teoría, marcar ausente una clase que no
  // fuera hoy/mañana. Ahora pasa por la misma transacción validada acá.
  const status = data?.status === "ausente" ? "ausente" : "presente";
  assertC(appId.length > 0, "Falta appId.");
  assertC(studentId.length > 0, "Falta studentId.");
  assertC(classId.length > 0, "Falta classId.");
  // FASE 2: solo el propio alumno (sesión firmada por loginStudent) o el staff.
  assertC(isStaffContext(context) || (context.auth && context.auth.uid === studentId), "Volvé a entrar al portal con tu DNI.");

  const db = admin.firestore();
  const todayD = todayKey();
  const clsRef = db.doc(`artifacts/${appId}/scheduledClasses/${classId}`);

  await db.runTransaction(async (tx) => {
    const clsSnap = await tx.get(clsRef);
    assertC(clsSnap.exists, "Clase no encontrada.");
    const cls = clsSnap.data();
    assertC(cls.studentId === studentId, "Clase no corresponde al alumno.");
    // Se puede confirmar desde una semana antes de la clase hasta el día
    // mismo, para que Sandra sepa con anticipación si el alumno va a venir.
    const daysAhead = daysBetween(todayD, cls.classDate);
    assertC(daysAhead >= 0 && daysAhead <= ATTENDANCE_WINDOW_DAYS, "Podés marcar tu asistencia desde una semana antes de la clase.");

    const isPresentStatus = (s) => s === "presente" || s === "present";
    const isAbsentStatus = (s) => s === "ausente" || s === "absent";
    const currentlyPresent = isPresentStatus(cls.attendanceStatus);
    const currentlyAbsent = isAbsentStatus(cls.attendanceStatus);
    const already = currentlyPresent || currentlyAbsent;

    // Ya tiene un estado final registrado -- se permite UNA sola corrección
    // (el alumno se equivocó de botón, o cambió de planes), nunca más
    // después de esa. Tocar de nuevo el mismo estado no cuenta como
    // corrección (evita que un doble tap gaste la única corrección).
    if (already) {
      const sameAsBefore = (currentlyPresent && status === "presente") || (currentlyAbsent && status === "ausente");
      if (sameAsBefore) return;
      assertC(cls.attendanceCorrected !== true, "Ya corregiste tu estado una vez para esta clase.");

      const stRef = db.doc(`artifacts/${appId}/students/${studentId}`);
      const stSnap = await tx.get(stRef);
      const st = stSnap.exists ? stSnap.data() : {};

      if (currentlyPresent && status === "ausente") {
        // Deshace los efectos de "presente": borra el registro de
        // asistencia y devuelve el crédito si se había descontado.
        if (cls.attendanceRefId) {
          tx.delete(db.doc(`artifacts/${appId}/attendance/${cls.attendanceRefId}`));
        }
        if (typeof st.remainingCredits === "number") {
          tx.update(stRef, { remainingCredits: admin.firestore.FieldValue.increment(1) });
        }
        tx.set(clsRef, {
          attendanceStatus: "ausente",
          attendanceSource: "public",
          attendanceCorrected: true,
          attendanceRefId: admin.firestore.FieldValue.delete(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        }, { merge: true });
        return;
      }

      // currentlyAbsent && status === "presente": aplica los mismos efectos
      // que el alta normal de "presente", más abajo.
      const studentName = st.name || st.fullName || "";
      const attId = `public_${studentId}_${cls.classDate}`;
      const attRef = db.doc(`artifacts/${appId}/attendance/${attId}`);
      tx.set(attRef, {
        studentId, studentName, classId,
        dateKey: cls.classDate, checkedAt: admin.firestore.FieldValue.serverTimestamp(),
        via: "public_pin_correction"
      }, { merge: true });
      tx.set(clsRef, {
        attendanceStatus: "presente",
        attendanceRefId: attRef.id,
        attendanceSource: "public",
        attendanceCorrected: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      if (typeof st.remainingCredits === "number") {
        tx.update(stRef, { remainingCredits: admin.firestore.FieldValue.increment(-1) });
      }
      return;
    }

    if (status === "ausente") {
      tx.set(clsRef, {
        attendanceStatus: "ausente",
        attendanceSource: "public",
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      return;
    }

    const stRef = db.doc(`artifacts/${appId}/students/${studentId}`);
    const stSnap = await tx.get(stRef);
    const st = stSnap.exists ? stSnap.data() : {};
    const studentName = st.name || st.fullName || "";

    // Usa la fecha real de la clase (no "hoy") para no mezclar el registro
    // de una confirmación anticipada con el de la clase de hoy del mismo alumno.
    const attId = `public_${studentId}_${cls.classDate}`;
    const attRef = db.doc(`artifacts/${appId}/attendance/${attId}`);

    tx.set(attRef, {
      studentId, studentName, classId,
      dateKey: cls.classDate, checkedAt: admin.firestore.FieldValue.serverTimestamp(),
      via: "public_pin"
    }, { merge: true });

    tx.set(clsRef, {
      // En español, igual que el resto de la app (panel de Sandra, etc.) —
      // antes se guardaba "present" en inglés y varias pantallas que
      // comparan el valor sin normalizar no reconocían el check-in.
      attendanceStatus: "presente",
      attendanceRefId: attRef.id,
      attendanceSource: "public",
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    if (typeof st.remainingCredits === "number") {
      tx.update(stRef, { remainingCredits: admin.firestore.FieldValue.increment(-1) });
    }
  });

  return { status: "ok", message: status === "ausente" ? "Ausencia registrada." : "Presente registrado." };
});

// ---------------- 2a) PIN de acceso a la página de escaneo standalone ----------------
// El PIN vive en artifacts/{appId}/scanAccess/config, protegido por reglas
// staff-only (ver firestore.rules). Se verifica acá, server-side, para no
// exponer el valor del PIN en una lectura pública de Firestore.
const SCAN_PIN_MAX_ATTEMPTS = 10; // por IP, en la ventana de LOGIN_WINDOW_MS

exports.verifyScanPin = functions.https.onCall(async (data, context) => {
  const appId = String(data?.appId || "");
  const pin = String(data?.pin || "").trim();
  assertC(appId.length > 0, "Falta appId.");
  assertC(pin.length > 0, "PIN inválido.");

  const db = admin.firestore();

  // Límite de intentos por IP: sin esto, un PIN de 4 dígitos se adivina
  // probando las 10.000 combinaciones. Mismo esquema que loginStudent.
  const now = Date.now();
  const ip = String(context.rawRequest?.ip || "unknown").slice(0, 64);
  const attemptRef = db.doc(`artifacts/${appId}/loginAttempts/scanpin_ip_${ip}`);
  await db.runTransaction(async (tx) => {
    const s = await tx.get(attemptRef);
    const d = s.exists ? s.data() : null;
    const active = withinWindow(d, now);
    if (active && d.count >= SCAN_PIN_MAX_ATTEMPTS) {
      throw new functions.https.HttpsError("resource-exhausted", "Demasiados intentos. Probá de nuevo en unos minutos.");
    }
    tx.set(attemptRef, { windowStart: active ? d.windowStart : now, count: (active ? (d.count || 0) : 0) + 1, lastAttemptAt: now }, { merge: true });
  });

  const snap = await db.doc(`artifacts/${appId}/scanAccess/config`).get();
  const storedPin = String(snap.exists ? (snap.data().pin || "") : "");
  if (!storedPin || storedPin !== pin) {
    return { ok: false };
  }
  await attemptRef.set({ windowStart: now, count: 0, lastAttemptAt: now }, { merge: true });
  return { ok: true };
});

// Permite al staff configurar/ver el PIN desde el panel de admin.
exports.setScanPin = functions.https.onCall(async (data, context) => {
  assertC(!!context.auth, "No autorizado.");
  assertC(ALLOWED_EMAILS.has(context.auth.token.email), "No autorizado.");
  const appId = String(data?.appId || "");
  const pin = String(data?.pin || "").trim();
  assertC(appId.length > 0, "Falta appId.");
  assertC(pin.length >= 4, "El PIN debe tener al menos 4 caracteres.");

  const db = admin.firestore();
  await db.doc(`artifacts/${appId}/scanAccess/config`).set({
    pin,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedBy: context.auth.token.email,
  }, { merge: true });
  return { status: "ok" };
});

// ---------------- 2a-bis) Alumno asigna nombre de invitado a su entrada ----------------
// El alumno le pone nombre y apellido a cada entrada que revende (antes solo
// figuraba el nombre del alumno comprador, no de quién realmente entra). Va
// por Cloud Function en vez de un permiso público de escritura directo a
// Firestore para poder validar acá que la entrada realmente le pertenece a
// ese studentId antes de aceptar el cambio.
exports.setTicketGuestName = functions.https.onCall(async (data, context) => {
  const appId = String(data?.appId || "");
  const eventId = String(data?.eventId || "");
  const ticketId = String(data?.ticketId || "");
  const studentId = String(data?.studentId || "");
  const guestName = String(data?.guestName || "").trim().slice(0, 80);
  assertC(appId.length > 0, "Falta appId.");
  assertC(eventId.length > 0, "Falta eventId.");
  assertC(ticketId.length > 0, "Falta ticketId.");
  assertC(studentId.length > 0, "Falta studentId.");
  assertC(isStaffContext(context) || (context.auth && context.auth.uid === studentId), "Volvé a entrar al portal con tu DNI.");

  const db = admin.firestore();
  const ticketRef = db.doc(`artifacts/${appId}/events/${eventId}/tickets/${ticketId}`);
  const snap = await ticketRef.get();
  assertC(snap.exists, "La entrada no existe.");
  assertC(snap.data().assignedTo === studentId, "Esa entrada no te pertenece.");

  await ticketRef.set({ guestName }, { merge: true });

  const studentTicketRef = db.doc(`artifacts/${appId}/studentTickets/${studentId}/tickets/${ticketId}`);
  const studentTicketSnap = await studentTicketRef.get();
  if (studentTicketSnap.exists) {
    await studentTicketRef.set({ guestName }, { merge: true });
  }

  return { status: "ok" };
});

// ---------------- 2b) Login de alumno por DNI (+ PIN opcional) ----------------
// Reemplaza las lecturas directas del cliente a `students`/`pinIndex` (que
// permitían enumerar DNIs sin límite) por una única función server-side con
// rate-limit por DNI y por IP. Si el alumno tiene un campo `pin` propio
// configurado, se exige; si no, se acepta solo el DNI (comportamiento actual,
// sin romper el acceso de alumnos existentes).
const LOGIN_MAX_ATTEMPTS_DNI = 8;
const LOGIN_MAX_ATTEMPTS_IP = 30;
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutos

function withinWindow(entry, now) {
  return entry && entry.windowStart && (now - entry.windowStart) < LOGIN_WINDOW_MS;
}

let secureLoginFlagWritten = false;
async function markSecureLoginAvailable(db, appId) {
  if (secureLoginFlagWritten) return;
  const ref = db.doc(`artifacts/${appId}/publicSettings/secureLogin`);
  const snap = await ref.get();
  if (!snap.exists || snap.data().available !== true) {
    await ref.set({ available: true, since: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  }
  secureLoginFlagWritten = true;
}

exports.loginStudent = functions.https.onCall(async (data, context) => {
  const appId = String(data?.appId || "");
  const dni = String(data?.dni || "").replace(/\D/g, "");
  const pin = String(data?.pin || "").replace(/\D/g, "");
  assertC(appId.length > 0, "Falta appId.");
  assertC(dni.length >= 7 && dni.length <= 8, "DNI inválido.");

  const db = admin.firestore();
  const now = Date.now();
  const ip = String(context.rawRequest?.ip || "unknown").slice(0, 64);
  const dniAttemptRef = db.doc(`artifacts/${appId}/loginAttempts/dni_${dni}`);
  const ipAttemptRef = db.doc(`artifacts/${appId}/loginAttempts/ip_${ip}`);

  await db.runTransaction(async (tx) => {
    const [dniSnap, ipSnap] = await Promise.all([tx.get(dniAttemptRef), tx.get(ipAttemptRef)]);
    const dniData = dniSnap.exists ? dniSnap.data() : null;
    const ipData = ipSnap.exists ? ipSnap.data() : null;

    if (withinWindow(dniData, now) && dniData.count >= LOGIN_MAX_ATTEMPTS_DNI) {
      throw new functions.https.HttpsError("resource-exhausted", "Demasiados intentos. Probá de nuevo en unos minutos.");
    }
    if (withinWindow(ipData, now) && ipData.count >= LOGIN_MAX_ATTEMPTS_IP) {
      throw new functions.https.HttpsError("resource-exhausted", "Demasiados intentos. Probá de nuevo en unos minutos.");
    }

    const dniWindowStart = withinWindow(dniData, now) ? dniData.windowStart : now;
    const ipWindowStart = withinWindow(ipData, now) ? ipData.windowStart : now;
    tx.set(dniAttemptRef, { windowStart: dniWindowStart, count: (withinWindow(dniData, now) ? (dniData.count || 0) : 0) + 1, lastAttemptAt: now }, { merge: true });
    tx.set(ipAttemptRef, { windowStart: ipWindowStart, count: (withinWindow(ipData, now) ? (ipData.count || 0) : 0) + 1, lastAttemptAt: now }, { merge: true });
  });

  const q = await db.collection(`artifacts/${appId}/students`).where("dni", "==", dni).limit(1).get();
  assertC(!q.empty, "DNI no encontrado.");

  const studentDoc = q.docs[0];
  const studentData = studentDoc.data() || {};
  assertC(studentData.isArchived !== true, "DNI no encontrado.");

  // El PIN vive en studentPins/{id} (privado). Mientras dure la migración
  // también se acepta el campo viejo `pin` del doc del alumno.
  const pinSnap = await db.doc(`artifacts/${appId}/studentPins/${studentDoc.id}`).get();
  const storedPin = (pinSnap.exists && pinSnap.data().pin) || studentData.pin || null;
  if (storedPin) {
    assertC(pin.length === 4, "PIN_REQUIRED");
    assertC(pin === String(storedPin), "PIN incorrecto.");
  }

  // Login correcto: resetear el contador de intentos por DNI.
  await dniAttemptRef.set({ windowStart: now, count: 0, lastAttemptAt: now }, { merge: true });

  // Antes el portal público quedaba con sesión anónima aunque ya hubiera
  // validado DNI+PIN -- las reglas de Firestore/Storage no tenían forma de
  // distinguir "cualquier visitante" de "este alumno ya identificado", así
  // que la foto de perfil y el detector de rango vocal quedaban abiertos a
  // que cualquiera los pisara para cualquier alumno. Este custom token ata
  // la sesión de Firebase Auth al studentId recién validado -- de acá en
  // más, request.auth.uid == studentId es prueba real de identidad, no solo
  // "alguien con sesión anónima".
  // CRÍTICO: va en try/catch propio y nunca bloquea el login. La primera
  // vez que se desplegó esto, createCustomToken tiraba (al cuentq de
  // servicio de la función le falta el rol "Service Account Token Creator"
  // para firmar el token) y como no estaba protegido, el error tumbaba
  // loginStudent entero -- nadie pudo entrar al portal hasta este fix.
  let customToken = null;
  try {
    customToken = await admin.auth().createCustomToken(studentDoc.id, { studentId: studentDoc.id });
  } catch (e) {
    console.error('[loginStudent] createCustomToken falló (no bloquea el login):', e.message);
  }

  // Fase 1 del plan de protección de datos: registrar quién ya entró con
  // sesión propia (para saber cuándo se pueden cerrar las reglas) y avisarle
  // al portal que el servidor ya emite tokens -- recién entonces el portal
  // les pide a las sesiones viejas que reingresen una vez. Mientras el
  // permiso IAM falte, customToken es null y no cambia nada.
  if (customToken) {
    try {
      await Promise.all([
        db.doc(`artifacts/${appId}/secureLogins/${studentDoc.id}`).set({
          lastAt: admin.firestore.FieldValue.serverTimestamp(),
          studentName: studentData.name || null,
        }, { merge: true }),
        markSecureLoginAvailable(db, appId),
      ]);
    } catch (e) {
      console.warn('[loginStudent] no se pudo registrar el ingreso seguro:', e.message);
    }
  }

  const { pin: _omitPin, ...safeStudentData } = studentData;
  return { id: studentDoc.id, customToken, ...safeStudentData };
});

// ---------------- 2b) Registrar comprobante de pago (server-side) ----------------
// El cliente sigue subiendo el archivo directo a Storage (mismas storage.rules
// de siempre), pero el documento en Firestore ahora lo crea esta función en vez
// del cliente: valida que el path pertenezca realmente a ese alumno y usa el
// tamaño/tipo reales del archivo ya subido en lugar de confiar en lo que
// declaró el cliente.
// ---------------- Inscripción pública al ciclo siguiente ----------------
// El formulario público (#/anotarme) NO escribe directo en Firestore: manda
// todo acá. Se valida cada campo, se frena el spam (campo trampa, límite por
// IP, uno por número de WhatsApp) y se guarda en
// artifacts/{appId}/enrollments/{ciclo}/public/wa_{numero}, que solo el
// staff puede leer.
exports.submitPublicSignup = functions.https.onCall(async (data, context) => {
  const appId = DEFAULT_APP_ID;
  const db = admin.firestore();
  // Campo trampa: una persona no lo ve; un robot lo completa. Se responde OK
  // para que no insista, pero no se guarda nada.
  if (String(data?.website || "").trim()) return { ok: true };

  const cycle = String(data?.cycle || "").replace(/\D/g, "").slice(0, 4);
  assertC(cycle.length === 4, "Ciclo inválido.");
  const cfgSnap = await db.doc(`artifacts/${appId}/enrollments/${cycle}`).get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : null;
  assertC(cfg && cfg.active === true && cfg.publicClosed !== true, "La inscripción no está abierta.");
  const openAt = cfg.publicOpenAt && cfg.publicOpenAt.toMillis ? cfg.publicOpenAt.toMillis() : Infinity;
  const isTest = !!cfg.publicTestToken && String(data?.testToken || "") === String(cfg.publicTestToken);
  assertC(Date.now() >= openAt || isTest, "La inscripción todavía no abrió.");

  const str = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  const txt = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, max);
  const firstName = str(data?.firstName, 60);
  const lastName = str(data?.lastName, 60);
  const whatsapp = String(data?.whatsapp || "").replace(/\D/g, "").slice(0, 15);
  const email = str(data?.email, 120).toLowerCase();
  const age = parseInt(String(data?.age || ""), 10);
  assertC(firstName.length >= 2 && lastName.length >= 2, "Completá nombre y apellido.");
  assertC(whatsapp.length >= 8, "Revisá el número de WhatsApp.");
  assertC(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email), "Revisá el email.");
  assertC(Number.isFinite(age) && age >= 4 && age <= 99, "Revisá la edad.");
  const minor = age < 18;
  const guardianName = minor ? str(data?.guardianName, 80) : "";
  const guardianWhatsapp = minor ? String(data?.guardianWhatsapp || "").replace(/\D/g, "").slice(0, 15) : "";
  if (minor) assertC(guardianName.length >= 2 && guardianWhatsapp.length >= 8, "Completá los datos del adulto responsable.");

  const pick = (v, allowed) => (Array.isArray(v) ? v : []).map(String).filter((x) => allowed.includes(x)).filter((x, i, a) => a.indexOf(x) === i);
  const one = (v, allowed, def) => (allowed.includes(String(v)) ? String(v) : def);
  const classType = one(data?.classType, ["individual", "group", "choir", "harmony", "unsure"], "unsure");
  const experience = one(data?.experience, ["none", "some", "yes"], "none");
  // Clases: lunes a jueves, de 12 a 19 hs.
  const days = pick(data?.days, ["lun", "mar", "mie", "jue"]);
  const slots = pick(data?.slots, ["12-14", "14-16", "16-19"]);
  const source = one(data?.source, ["instagram", "recomendacion", "google", "muestra", "otro"], "otro");
  const dni = String(data?.dni || "").replace(/\D/g, "").slice(0, 9);
  const comment = txt(data?.comment, 600);
  assertC(data?.accepted === true, "Falta aceptar las condiciones.");

  // Límite por IP: 6 envíos por hora.
  const ip = String(context.rawRequest?.ip || "unknown").replace(/[^\w.:-]/g, "_").slice(0, 64);
  const rateRef = db.doc(`artifacts/${appId}/loginAttempts/signup_${ip}`);
  const ref = db.doc(`artifacts/${appId}/enrollments/${cycle}/public/wa_${whatsapp}`);
  const result = await db.runTransaction(async (tx) => {
    // En una transacción todas las lecturas van antes que cualquier escritura.
    const rate = await tx.get(rateRef);
    const existing = await tx.get(ref);
    const now = Date.now();
    const r = rate.exists ? rate.data() : {};
    const windowStart = Number(r.windowStart) || 0;
    const count = now - windowStart < 3600000 ? Number(r.count) || 0 : 0;
    if (count >= 6) throw new functions.https.HttpsError("resource-exhausted", "Se enviaron demasiadas inscripciones desde esta conexión. Probá más tarde.");
    tx.set(rateRef, { windowStart: count === 0 ? now : windowStart, count: count + 1 }, { merge: true });
    if (existing.exists) return { duplicate: true };
    tx.set(ref, {
      cycle, firstName, lastName, whatsapp, email, age, minor, guardianName, guardianWhatsapp,
      classType, experience, days, slots, source, dni, comment,
      status: "nuevo", test: isTest && Date.now() < openAt,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { duplicate: false };
  });
  return { ok: true, duplicate: !!result.duplicate };
});

exports.submitReceipt = functions.https.onCall(async (data, context) => {
  const appId = String(data?.appId || "");
  const studentId = String(data?.studentId || "");
  const storagePath = String(data?.storagePath || "");
  const url = String(data?.url || "");
  const filename = String(data?.filename || "");
  assertC(appId.length > 0, "Falta appId.");
  assertC(studentId.length > 0, "Falta studentId.");
  assertC(storagePath.length > 0, "Falta el archivo.");
  // Solo el propio alumno (sesión firmada por loginStudent, uid = id del
  // alumno) o el staff pueden registrar un comprobante a su nombre.
  assertC(isStaffContext(context) || (context.auth && context.auth.uid === studentId), "Volvé a entrar al portal con tu DNI.");

  const expectedPrefix = `artifacts/${appId}/students/${studentId}/receipts/`;
  assertC(storagePath.startsWith(expectedPrefix), "Ruta de archivo inválida.");

  const db = admin.firestore();
  const studentSnap = await db.doc(`artifacts/${appId}/students/${studentId}`).get();
  assertC(studentSnap.exists, "Alumno no encontrado.");
  assertC(studentSnap.data()?.isArchived !== true, "Alumno no encontrado.");

  const file = admin.storage().bucket().file(storagePath);
  const [exists] = await file.exists();
  assertC(exists, "El archivo no se terminó de subir. Probá de nuevo.");
  const [metadata] = await file.getMetadata();
  const size = Number(metadata.size) || 0;
  const contentType = metadata.contentType || "application/octet-stream";
  assertC(size > 0 && size <= 15 * 1024 * 1024, "El archivo supera el tamaño permitido.");
  const allowedTypes = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
  assertC(allowedTypes.includes(contentType), "Formato de archivo no permitido.");

  const docRef = db.collection(`artifacts/${appId}/students/${studentId}/receipts`).doc();
  await docRef.set({
    studentId,
    storagePath,
    url,
    filename: filename || storagePath.split("/").pop(),
    size,
    mime: contentType,
    contentType,
    status: "pending",
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  return { ok: true, id: docRef.id };
});

// ---------------- 3) Descarga de YouTube via yt-dlp (cliente tv_embedded) ----------------
const https_mod = require("https");
const { spawn }  = require("child_process");
const fs_mod     = require("fs");
const path_mod   = require("path");
const os_mod     = require("os");

const YT_DLP_BIN = "/tmp/yt-dlp";
let ytDlpReady = false;

// Descarga el binario de yt-dlp siguiendo redirects con el módulo https nativo
function downloadBin(url, dest) {
  return new Promise((resolve, reject) => {
    function get(u) {
      https_mod.get(u, { timeout: 30000 }, (res) => {
        if ((res.statusCode === 301 || res.statusCode === 302) && res.headers.location) {
          return get(res.headers.location);
        }
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        const file = fs_mod.createWriteStream(dest);
        res.pipe(file);
        file.on("finish", () => file.close(() => resolve()));
        file.on("error", (e) => { try { fs_mod.unlinkSync(dest); } catch {} reject(e); });
      }).on("error", reject).on("timeout", () => reject(new Error("Timeout descargando yt-dlp")));
    }
    get(url);
  });
}

async function ensureYtDlp() {
  if (ytDlpReady && fs_mod.existsSync(YT_DLP_BIN)) return;
  console.log("[yt-dlp] Descargando binario...");
  await downloadBin("https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp", YT_DLP_BIN);
  fs_mod.chmodSync(YT_DLP_BIN, 0o755);
  ytDlpReady = true;
  console.log("[yt-dlp] Binario listo");
}

async function runYtDlp(url, cookieStr) {
  await ensureYtDlp();

  const tmpId  = Date.now().toString();
  const tmpTpl = path_mod.join(os_mod.tmpdir(), `${tmpId}.%(ext)s`);

  // Escribir cookies en formato Netscape si las tenemos
  let cookiePath = null;
  if (cookieStr && cookieStr.trim()) {
    cookiePath = path_mod.join(os_mod.tmpdir(), `cookies_${tmpId}.txt`);
    const trimmed = cookieStr.trim();
    let cookieFileContent;

    if (trimmed.startsWith("# Netscape") || trimmed.includes("\t")) {
      // Ya viene en formato Netscape (exportado por extensión del browser) — usarlo directo
      cookieFileContent = trimmed;
      console.log("[yt-dlp] Cookies en formato Netscape (extensión de browser)");
    } else {
      // Formato raw (name=value; name2=value2) — convertir a Netscape
      const lines = ["# Netscape HTTP Cookie File"];
      trimmed.split(";").forEach(pair => {
        const eq = pair.indexOf("=");
        if (eq < 0) return;
        const name  = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        lines.push(`.youtube.com\tTRUE\t/\tFALSE\t9999999999\t${name}\t${value}`);
      });
      cookieFileContent = lines.join("\n");
      console.log(`[yt-dlp] Cookies convertidas a Netscape (${lines.length - 1} cookies)`);
    }

    fs_mod.writeFileSync(cookiePath, cookieFileContent);
  }

  // Con cookies: un intento directo. Sin cookies: probar clientes alternativos
  const attempts = cookieStr
    ? [{ client: "web", extra: [] }]  // con cookies el cliente web funciona
    : [
        { client: "tv_embedded", extra: [] },
        { client: "ios",         extra: [] },
        { client: "android",     extra: [] },
      ];

  for (const { client, extra } of attempts) {
    console.log(`[yt-dlp] client=${client}, cookies=${!!cookieStr}...`);
    try {
      await new Promise((resolve, reject) => {
        const args = [
          url,
          "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio",
          "--extractor-args", `youtube:player_client=${client}`,
          "-o", tmpTpl,
          "--no-playlist",
          "--no-warnings",
          "--socket-timeout", "30",
          "--retries", "2",
          ...extra,
        ];
        if (cookiePath) args.push("--cookies", cookiePath);

        const proc = spawn(YT_DLP_BIN, args);
        let stderr = "";
        proc.stderr.on("data", d => { stderr += d.toString(); });
        proc.on("error", reject);
        proc.on("close", code => {
          if (code === 0) return resolve();
          reject(new Error(stderr.split("\n").filter(Boolean).pop() || `exit ${code}`));
        });
      });

      const outFiles = fs_mod.readdirSync(os_mod.tmpdir()).filter(f => f.startsWith(tmpId) && !f.includes("cookies"));
      if (!outFiles.length) throw new Error("Sin archivo de salida");

      const outPath = path_mod.join(os_mod.tmpdir(), outFiles[0]);
      const ext     = path_mod.extname(outPath).replace(".", "");
      const buffer  = fs_mod.readFileSync(outPath);
      try { fs_mod.unlinkSync(outPath); } catch {}
      if (cookiePath) try { fs_mod.unlinkSync(cookiePath); } catch {}

      const mimes = { m4a:"audio/mp4", mp4:"audio/mp4", webm:"audio/webm", ogg:"audio/ogg", opus:"audio/ogg" };
      console.log(`[yt-dlp] OK — client=${client}, ${Math.round(buffer.length/1024)}KB`);
      return { buffer, mimeType: mimes[ext] || "audio/webm", filename: `audio.${ext}` };

    } catch (e) {
      console.log(`[yt-dlp] client=${client} falló: ${e.message}`);
    }
  }

  if (cookiePath) try { fs_mod.unlinkSync(cookiePath); } catch {}
  throw new Error(cookieStr
    ? "yt-dlp falló incluso con cookies. Verificá que las cookies sean válidas."
    : "yt-dlp no pudo descargar. Configurá las cookies de YouTube para mejor resultado.");
}

// ---------------- 3b) Búsqueda de YouTube via Piped ----------------
exports.ytSearch = functions
  .runWith({ timeoutSeconds: 30, memory: "256MB" })
  .https.onRequest(async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    // Solo staff: antes estaba abierta a cualquiera en internet (costos).
    if (!(await isStaffRequest(req))) { res.status(403).json({ error: "No autorizado." }); return; }

    const q = req.query.q;
    if (!q) { res.status(400).json({ error: "Missing q" }); return; }

    const PIPED = ["https://pipedapi.kavin.rocks", "https://pipedapi.adminforge.de", "https://piped-api.garudalinux.org"];
    let lastErr = "no instances";

    for (const base of PIPED) {
      try {
        const ctrl = new AbortController();
        setTimeout(() => ctrl.abort(), 10000);
        const r = await fetch(`${base}/search?q=${encodeURIComponent(q)}&filter=all`, { signal: ctrl.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = await r.json();
        const results = (data.items || [])
          .filter(i => i.url?.startsWith("/watch?v="))
          .slice(0, 8)
          .map(i => ({
            videoId:      i.url.replace("/watch?v=", ""),
            title:        i.title,
            thumbnail:    i.thumbnail,
            duration:     i.duration,
            uploaderName: i.uploaderName,
          }));
        res.json({ results });
        return;
      } catch (e) { lastErr = e.message; }
    }
    res.status(500).json({ error: `Search failed: ${lastErr}` });
  });

exports.ytDownload = functions
  .runWith({ timeoutSeconds: 300, memory: "512MB" })
  .https.onRequest(async (req, res) => {
    res.set("Access-Control-Allow-Origin", "*");
    res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Content-Type, Authorization");
    if (req.method === "OPTIONS") { res.status(204).send(""); return; }
    // Solo staff: antes estaba abierta a cualquiera en internet (costos).
    if (!(await isStaffRequest(req))) { res.status(403).json({ error: "No autorizado." }); return; }
    if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed" }); return; }

    const { url, cookieStr } = req.body || {};
    if (!url || !/youtube\.com|youtu\.be/.test(url)) {
      res.status(400).json({ error: "URL de YouTube inválida" }); return;
    }

    try {
      const { buffer, mimeType, filename } = await runYtDlp(url, cookieStr || "");
      res.set("Content-Type", mimeType);
      res.set("Content-Disposition", `attachment; filename="${filename}"`);
      res.status(200).send(buffer);
    } catch (e) {
      console.error("[ytDownload]", e.message);
      res.status(500).json({ error: e.message });
    }
  });

// ──────────────────────────────────────────────────────────────────────────────
// 4b) TRIGGER: Notificar al admin cuando un alumno sube un comprobante
// ──────────────────────────────────────────────────────────────────────────────
exports.onNewReceipt = functions.firestore
  .document('artifacts/{appId}/students/{studentId}/receipts/{receiptId}')
  .onCreate(async (snap, context) => {
    const { appId, studentId } = context.params;
    const receipt = snap.data() || {};

    try {
      // Obtener nombre del alumno
      const studentDoc = await admin.firestore()
        .doc(`artifacts/${appId}/students/${studentId}`).get();
      const studentName = studentDoc.data()?.name || 'Un alumno';

      // Obtener tokens de administrador
      const tokensSnap = await admin.firestore()
        .collection(`artifacts/${appId}/adminTokens`)
        .get();

      const tokens = tokensSnap.docs
        .map(d => d.data()?.token || d.id)
        .filter(t => t && t.length > 20);

      if (!tokens.length) {
        console.log('[Receipt] Sin tokens de admin registrados');
        return;
      }

      const amountStr = receipt.amount
        ? `$${Number(receipt.amount).toLocaleString('es-AR')}`
        : 'un comprobante';

      const nTitle = '💳 Nuevo comprobante de pago';
      const nBody  = `${studentName} subió ${amountStr}. Revisá los recibos.`;
      const adminUrl = 'https://estudiosandrapaloschi.web.app/';
      const result = await admin.messaging().sendEachForMulticast({
        tokens,
        notification: { title: nTitle, body: nBody },
        data: { url: adminUrl },   // ← leído por el service worker en notificationclick
        webpush: {
          headers: { Urgency: "high" },
          notification: {
            title: nTitle,
            body:  nBody,
            icon:  '/icon-192-inverted.png',
            badge: '/icon-32-inverted.png',
            tag:   'nuevo-comprobante',
          },
          fcmOptions: { link: adminUrl },
        },
      });

      // Limpiar tokens inválidos que FCM rechazó
      const invalidTokens = [];
      result.responses.forEach((resp, idx) => {
        if (!resp.success && (resp.error?.code === 'messaging/registration-token-not-registered' || resp.error?.code === 'messaging/invalid-registration-token')) {
          invalidTokens.push(tokensSnap.docs[idx].ref);
        }
      });
      if (invalidTokens.length) {
        const batchDel = admin.firestore().batch();
        invalidTokens.forEach(ref => batchDel.delete(ref));
        await batchDel.commit();
        console.log(`[Receipt] Tokens inválidos eliminados: ${invalidTokens.length}`);
      }

      console.log(`[Receipt] Notificaciones enviadas: ${result.successCount}/${tokens.length}`);
    } catch (e) {
      console.error('[Receipt] Error en trigger:', e.message);
    }
  });

// ---------------- 3a) Turnos de clase de prueba ocupados (dato público) ----------------
// La página pública necesita saber qué turnos ya están pedidos, pero no
// tiene que poder leer los pedidos (nombre, WhatsApp, email). Cada vez que
// cambia un pedido se recalcula una lista con solo "fecha|hora" y se
// publica en publicData/trialTaken.
const rebuildTrialTaken = async (appId) => {
  const db = admin.firestore();
  const snap = await db.collection(`artifacts/${appId}/trialRequests`).where("status", "in", ["pending", "confirmed"]).get();
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
  const keys = [...new Set(snap.docs.map((d) => d.data()).filter((r) => r.date && r.startTime && String(r.date) >= today).map((r) => `${r.date}|${r.startTime}`))];
  await db.doc(`artifacts/${appId}/publicData/trialTaken`).set({ keys, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
};
exports.syncTrialTaken = functions.firestore
  .document("artifacts/{appId}/trialRequests/{requestId}")
  .onWrite(async (change, context) => {
    try { await rebuildTrialTaken(context.params.appId); } catch (e) { console.error("[TrialTaken]", e.message); }
  });

// ---------------- 3b) Nueva solicitud de pre-inscripción (push a admin) ----------------
exports.onNewTrialRequest = functions.firestore
  .document('artifacts/{appId}/trialRequests/{requestId}')
  .onCreate(async (snap, context) => {
    const { appId } = context.params;
    const req = snap.data() || {};

    try {
      const tokensSnap = await admin.firestore()
        .collection(`artifacts/${appId}/adminTokens`)
        .get();

      const tokens = tokensSnap.docs
        .map(d => d.data()?.token || d.id)
        .filter(t => t && t.length > 20);

      if (!tokens.length) {
        console.log('[TrialRequest] Sin tokens de admin registrados');
        return;
      }

      const name = req.name || 'Alguien';
      const when = req.date && req.startTime ? ` para el ${req.date} a las ${req.startTime} hs` : '';

      const nTitle = '🎤 Nueva solicitud de inscripción';
      const nBody  = `${name} pidió un turno${when}. Revisá Pre-inscriptos.`;
      const adminUrl = 'https://estudiosandrapaloschi.web.app/';
      const result = await admin.messaging().sendEachForMulticast({
        tokens,
        notification: { title: nTitle, body: nBody },
        data: { url: adminUrl },
        webpush: {
          headers: { Urgency: "high" },
          notification: {
            title: nTitle,
            body:  nBody,
            icon:  '/icon-192-inverted.png',
            badge: '/icon-32-inverted.png',
            tag:   'nueva-inscripcion',
          },
          fcmOptions: { link: adminUrl },
        },
      });

      const invalidTokens = [];
      result.responses.forEach((resp, idx) => {
        if (!resp.success && (resp.error?.code === 'messaging/registration-token-not-registered' || resp.error?.code === 'messaging/invalid-registration-token')) {
          invalidTokens.push(tokensSnap.docs[idx].ref);
        }
      });
      if (invalidTokens.length) {
        const batchDel = admin.firestore().batch();
        invalidTokens.forEach(ref => batchDel.delete(ref));
        await batchDel.commit();
      }

      console.log(`[TrialRequest] Notificaciones enviadas: ${result.successCount}/${tokens.length}`);
    } catch (e) {
      console.error('[TrialRequest] Error en trigger:', e.message);
    }
  });

// ---------------- 4) Reconstruir pinIndex desde students (ADMIN) ----------------
exports.reindexPins = functions.https.onCall(async (data, context) => {
  assertC(context.auth && context.auth.token && context.auth.token.email, "No autenticado.");
  const email = context.auth.token.email;
  assertC(ALLOWED_EMAILS.has(email), "No autorizado.");

  const appId = String(data?.appId || "");
  assertC(appId.length > 0, "Falta appId.");

  const db = admin.firestore();
  const studentsRef = db.collection(`artifacts/${appId}/students`);
  const snap = await studentsRef.get();

  const batch = db.bulkWriter();
  let count = 0;
  for (const doc of snap.docs) {
    const s = doc.data() || {};
    const dni = String(s.dni || s.DNI || "").replace(/\D/g, "");
    if (dni.length >= 4) {
      const pin4 = dni.slice(-4);
      const entryRef = db.doc(`artifacts/${appId}/pinIndex/${pin4}/entries/${doc.id}`);
      batch.set(entryRef, {
        studentId: doc.id,
        studentName: s.name || s.fullName || "",
        dni: dni,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      count++;
    }
  }
  await batch.close();
  return { updated: count };
});

// ──────────────────────────────────────────────────────────────────────────────
// 5) NOTIFICACIONES PUSH (Firebase Cloud Messaging)
// ──────────────────────────────────────────────────────────────────────────────
exports.sendPushNotification = functions.https.onCall(async (data, context) => {
  assertC(context.auth && context.auth.token && context.auth.token.email, "No autenticado.");
  assertC(ALLOWED_EMAILS.has(context.auth.token.email), "No autorizado.");

  const { studentIds, title, body, appId: dataAppId, url } = data;

  if (!title || !body) throw new functions.https.HttpsError("invalid-argument", "title y body son requeridos.");

  const targetAppId = dataAppId || "1:786390581865:web:ed47531cf7415ae5ca18f8";

  // Recopilar todos los FCM tokens de los alumnos seleccionados (junto con
  // la referencia al doc, para poder borrar los que FCM rechace)
  const tokenDocs = [];
  const ids = Array.isArray(studentIds) ? studentIds : [];

  for (const sid of ids) {
    try {
      const tokensSnap = await admin.firestore()
        .collection(`artifacts/${targetAppId}/students/${sid}/deviceTokens`)
        .where("enabled", "==", true)
        .get();
      tokensSnap.forEach(d => { if (d.data()?.token) tokenDocs.push({ token: d.data().token, ref: d.ref }); });
    } catch (e) { console.error(`[Push] token fetch error for ${sid}:`, e.message); }
  }

  if (!tokenDocs.length) return { sent: 0, message: "Sin dispositivos registrados para notificaciones." };

  // Enviar usando multicast (lotes de 500)
  let successCount = 0, failureCount = 0;
  const staleRefs = [];
  const BATCH = 500;
  for (let i = 0; i < tokenDocs.length; i += BATCH) {
    const batch = tokenDocs.slice(i, i + BATCH);
    try {
      const fullTitle = title.includes('Sandra') ? title : `Estudio de Canto Sandra Paloschi`;
      const targetUrl = url || "https://estudiosandrapaloschi.web.app/#/checkin?a=1:786390581865:web:ed47531cf7415ae5ca18f8";
      const result = await admin.messaging().sendEachForMulticast({
        tokens: batch.map(t => t.token),
        notification: { title, body },
        // data.url es leído por el service worker en notificationclick
        data: { url: targetUrl },
        webpush: {
          headers: { Urgency: "high" },
          notification: {
            title,
            body,
            icon:  "/icon-192.png",
            badge: "/icon-32.png",
            vibrate: [200, 100, 200],
            tag: "estudio-sp",
          },
          fcmOptions: { link: targetUrl },
        },
      });
      successCount += result.successCount;
      failureCount += result.failureCount;
      // Antes esto no pasaba nunca para los alumnos (sólo existía para
      // adminTokens) — un token vencido se reintentaba para siempre sin que
      // nadie se enterara de que ese alumno en realidad no recibe nada.
      result.responses.forEach((resp, idx) => {
        if (!resp.success && (resp.error?.code === 'messaging/registration-token-not-registered' || resp.error?.code === 'messaging/invalid-registration-token')) {
          staleRefs.push(batch[idx].ref);
        }
      });
    } catch (e) { console.error("[Push] multicast error:", e.message); failureCount += batch.length; }
  }

  if (staleRefs.length) {
    const batchDel = admin.firestore().batch();
    staleRefs.forEach(ref => batchDel.delete(ref));
    await batchDel.commit();
    console.log(`[Push] Tokens de alumnos inválidos eliminados: ${staleRefs.length}`);
  }

  console.log(`[Push] Enviadas: ${successCount}, Fallidas: ${failureCount}`);
  return { sent: successCount, failed: failureCount };
});

// ──────────────────────────────────────────────────────────────────────────────
// 5c) RECORDATORIOS DE CLASE (manual + automático a las 22hs Argentina)
// ──────────────────────────────────────────────────────────────────────────────
const DEFAULT_APP_ID = "1:786390581865:web:ed47531cf7415ae5ca18f8";

function tomorrowKey() {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return fmt.format(d);
}

function getSpanishDay(dateKey) {
  try {
    const [y, m, d] = dateKey.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    return date.toLocaleDateString('es-AR', { weekday: 'long' });
  } catch { return ''; }
}

async function _sendRemindersForDate(appId, dateKey, source, skipIfAlreadySent = false) {
  const db = admin.firestore();

  const logRef = db.doc(`artifacts/${appId}/reminderLog/${dateKey}`);

  if (skipIfAlreadySent) {
    const logSnap = await logRef.get();
    if (logSnap.exists && logSnap.data().sent) {
      console.log(`[Reminders] Ya enviado para ${dateKey}, saltando.`);
      const prev = logSnap.data();
      return { skipped: true, reason: 'already_sent', sent: prev.count || 0, total: prev.total || 0, noToken: prev.noToken || 0 };
    }
  }

  // Clases del día
  const classesSnap = await db.collection(`artifacts/${appId}/scheduledClasses`)
    .where('classDate', '==', dateKey)
    .get();

  if (classesSnap.empty) {
    await logRef.set({ sent: true, sentAt: admin.firestore.FieldValue.serverTimestamp(), source, count: 0 });
    return { sent: 0 };
  }

  // Agrupar por alumno (el horario más temprano del día)
  // El campo real en scheduledClasses es startTime — classTime nunca
  // existió, así que "info.time" siempre había sido '' y el recordatorio
  // nunca decía la hora (quedaba "Sin hora" en el log de envíos).
  const studentMap = {};
  classesSnap.forEach(d => {
    const cls = d.data();
    if (!cls.studentId || cls.status === 'cancelled') return;
    const existing = studentMap[cls.studentId];
    if (!existing || (cls.startTime || '') < existing.time) {
      studentMap[cls.studentId] = { time: cls.startTime || '', classId: d.id };
    }
  });

  const dayName = getSpanishDay(dateKey);
  let totalSent = 0;
  let noTokenCount = 0;
  let errorCount = 0;
  const staleRefs = [];

  for (const [studentId, info] of Object.entries(studentMap)) {
    try {
      // Nombre del alumno
      const stuDoc = await db.doc(`artifacts/${appId}/students/${studentId}`).get();
      const firstName = ((stuDoc.data()?.name || stuDoc.data()?.fullName || 'alumno').split(' ')[0]);

      // Tokens FCM
      const tokensSnap = await db
        .collection(`artifacts/${appId}/students/${studentId}/deviceTokens`)
        .where('enabled', '==', true)
        .get();
      const tokenDocs = tokensSnap.docs.filter(d => d.data()?.token);
      if (!tokenDocs.length) { noTokenCount++; continue; }

      const title = 'Estudio de Canto Sandra Paloschi 🎵';
      const timeStr = info.time ? ` a las ${info.time} hs` : '';
      const dayStr  = dayName ? ` el ${dayName}` : ' mañana';
      const body = `Hola ${firstName}! 🎵 Te recuerdo que tenés clase${dayStr}${timeStr}. ¡Nos vemos!`;
      // openAttendance va HORNEADO en la URL del link (no solo en "data"):
      // en iOS, tocar la notificación puede resolverse con el manejo nativo
      // del sistema en vez de pasar por nuestro notificationclick, y ahí
      // "data" no llega — pero fcmOptions.link sí se respeta siempre. Así el
      // alumno abre directo el modal de marcar asistencia de esa clase, en
      // vez de tener que buscarla a mano en la pestaña Clases.
      const portalUrl = `https://estudiosandrapaloschi.web.app/#/checkin?a=${appId}${info.classId ? `&openAttendance=${encodeURIComponent(info.classId)}` : ''}`;
      const commonData = {
        url: portalUrl, classId: info.classId || '', studentId, appId,
        type: 'classReminder',
      };

      // iOS (WebKit) no soporta botones de acción en notificaciones de todos
      // modos, y ahí el formato "solo datos" resultó menos confiable para que
      // el navegador la muestre — así que solo a iOS/desconocido se le manda
      // con "notification" (entrega garantizada). Android/Web sí reciben el
      // formato solo-datos, que ahí es confiable y deja armar los botones
      // "Voy"/"No puedo" en el service worker (ver firebase-messaging-sw.js).
      const iosTokenDocs   = tokenDocs.filter(d => d.data()?.platform !== 'Android' && d.data()?.platform !== 'Web');
      const otherTokenDocs = tokenDocs.filter(d => d.data()?.platform === 'Android' || d.data()?.platform === 'Web');
      let anySuccess = false;

      const handleResult = (result, docs) => {
        result.responses.forEach((resp, idx) => {
          if (resp.success) anySuccess = true;
          if (!resp.success && (resp.error?.code === 'messaging/registration-token-not-registered' || resp.error?.code === 'messaging/invalid-registration-token')) {
            staleRefs.push(docs[idx].ref);
          }
        });
      };

      if (iosTokenDocs.length) {
        const result = await admin.messaging().sendEachForMulticast({
          tokens: iosTokenDocs.map(d => d.data().token),
          notification: { title, body },
          data: commonData,
          webpush: {
            notification: { title, body, icon: '/icon-192.png', badge: '/icon-32.png', vibrate: [200, 100, 200] },
            fcmOptions: { link: portalUrl },
          },
        });
        handleResult(result, iosTokenDocs);
      }

      if (otherTokenDocs.length) {
        const result = await admin.messaging().sendEachForMulticast({
          tokens: otherTokenDocs.map(d => d.data().token),
          data: { ...commonData, title, body },
          webpush: { fcmOptions: { link: portalUrl } },
        });
        handleResult(result, otherTokenDocs);
      }

      if (anySuccess) totalSent++;
    } catch (e) {
      errorCount++;
      console.error(`[Reminders] Error para ${studentId}:`, e.message);
    }
  }

  if (staleRefs.length) {
    const batchDel = db.batch();
    staleRefs.forEach(ref => batchDel.delete(ref));
    await batchDel.commit();
    console.log(`[Reminders] Tokens de alumnos inválidos eliminados: ${staleRefs.length}`);
  }

  const total = Object.keys(studentMap).length;
  // Antes acá sólo se guardaba `count` (cuántos recibieron el push) — no
  // había forma de distinguir "no tenía nada que avisar" de "no lo pude
  // avisar", así que ninguna pantalla podía mostrar el resultado real.
  await logRef.set({
    sent: true, sentAt: admin.firestore.FieldValue.serverTimestamp(), source,
    count: totalSent, total, noToken: noTokenCount, errors: errorCount,
  });
  console.log(`[Reminders] Enviados: ${totalSent} de ${total} alumnos (${source}) — sin token: ${noTokenCount}, errores: ${errorCount}`);
  return { sent: totalSent, total, noToken: noTokenCount, errors: errorCount };
}

// Manual: por defecto respeta el log del día (si el automático ya corrió,
// no reenvía) — antes siempre mandaba de nuevo, duplicando el aviso a cada
// alumno si se apretaba el botón después de las 22hs. `force: true` permite
// reenviar a propósito si Sandra realmente lo quiere.
exports.sendManualReminders = functions.https.onCall(async (data, context) => {
  assertC(context.auth && context.auth.token && context.auth.token.email, "No autenticado.");
  assertC(ALLOWED_EMAILS.has(context.auth.token.email), "No autorizado.");
  const appId   = data?.appId   || DEFAULT_APP_ID;
  const dateKey = data?.dateKey || tomorrowKey();
  const force   = data?.force === true;
  return await _sendRemindersForDate(appId, dateKey, 'manual', !force);
});

// Automático a las 22:00 Argentina — solo envía si no se hizo manual ese día
exports.scheduledClassReminders = functions.pubsub
  .schedule('0 22 * * *')
  .timeZone('America/Argentina/Buenos_Aires')
  .onRun(async () => {
    return await _sendRemindersForDate(DEFAULT_APP_ID, tomorrowKey(), 'auto', true);
  });

// ──────────────────────────────────────────────────────────────────────────────
// 5d) AVISO A SANDRA: clases sin marcar presente/ausente — diario a las 22hs
// ──────────────────────────────────────────────────────────────────────────────
function daysAgoKey(n) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  const d = new Date();
  d.setDate(d.getDate() - n);
  return fmt.format(d);
}

function isMarked(status) {
  const s = String(status || '').toLowerCase();
  return s === 'presente' || s === 'present' || s === 'ausente' || s === 'absent';
}

async function _countUnmarkedAttendance(appId) {
  const db = admin.firestore();
  const snap = await db.collection(`artifacts/${appId}/scheduledClasses`)
    .where('classDate', '>=', daysAgoKey(60))
    .where('classDate', '<=', todayKey())
    .get();

  return snap.docs.filter(d => {
    const c = d.data();
    return c.status !== 'cancelled' && !isMarked(c.attendanceStatus);
  }).length;
}

exports.unmarkedAttendanceReminder = functions.pubsub
  .schedule('0 22 * * *')
  .timeZone(TZ)
  .onRun(async () => {
    const appId = DEFAULT_APP_ID;
    try {
      const count = await _countUnmarkedAttendance(appId);
      if (count === 0) {
        console.log('[UnmarkedAttendance] Sin pendientes.');
        return { sent: 0, count: 0 };
      }

      const tokensSnap = await admin.firestore()
        .collection(`artifacts/${appId}/adminTokens`)
        .get();
      const tokens = tokensSnap.docs
        .map(d => d.data()?.token || d.id)
        .filter(t => t && t.length > 20);

      if (!tokens.length) {
        console.log('[UnmarkedAttendance] Sin tokens de admin registrados.');
        return { sent: 0, count, reason: 'no_tokens' };
      }

      const title = '⏰ Asistencia sin marcar';
      const body = `Tenés ${count} clase${count !== 1 ? 's' : ''} sin marcar presente/ausente.`;
      const adminUrl = 'https://estudiosandrapaloschi.web.app/';

      const result = await admin.messaging().sendEachForMulticast({
        tokens,
        notification: { title, body },
        data: { url: adminUrl },
        webpush: {
          headers: { Urgency: "high" },
          notification: {
            title, body,
            icon: '/icon-192-inverted.png',
            badge: '/icon-32-inverted.png',
            tag: 'asistencia-pendiente',
          },
          fcmOptions: { link: adminUrl },
        },
      });

      console.log(`[UnmarkedAttendance] count=${count} sent=${result.successCount}/${tokens.length}`);
      return { sent: result.successCount, count };
    } catch (e) {
      console.error('[UnmarkedAttendance] Error:', e.message);
      return { error: e.message };
    }
  });

// ──────────────────────────────────────────────────────────────────────────────
// 5d) COPIA DE SEGURIDAD AUTOMÁTICA (todas las noches, 4:00 Argentina)
// ──────────────────────────────────────────────────────────────────────────────
// Exporta TODA la base de Firestore al bucket del proyecto, en una carpeta
// por fecha: gs://<proyecto>.firebasestorage.app/backups-firestore/AAAA-MM-DD
// (el bucket viejo <proyecto>.appspot.com no existe en este proyecto)
// Requiere (una sola vez) darle a la cuenta de servicio de App Engine el rol
// "Cloud Datastore Import Export Admin" en IAM.
exports.scheduledFirestoreBackup = functions
  .runWith({ timeoutSeconds: 300, memory: "256MB" })
  .pubsub.schedule('0 4 * * *')
  .timeZone(TZ)
  .onRun(async () => {
    const projectId = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || admin.app().options.projectId;
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
    const dateKey = fmt.format(new Date());
    const client = new admin.firestore.v1.FirestoreAdminClient();
    const name = client.databasePath(projectId, '(default)');
    const outputUriPrefix = `gs://${projectId}.firebasestorage.app/backups-firestore/${dateKey}`;
    try {
      const [op] = await client.exportDocuments({ name, outputUriPrefix, collectionIds: [] });
      console.log(`[Backup] Exportación iniciada: ${op.name} → ${outputUriPrefix}`);
      // Borrar los backups de más de 60 días (uno por día; si no, crece sin límite).
      try {
        const bucket = admin.storage().bucket(`${projectId}.firebasestorage.app`);
        const [, , resp] = await bucket.getFiles({ prefix: "backups-firestore/", delimiter: "/", autoPaginate: false });
        const cut = new Date(Date.now() - 60 * 864e5);
        const cutKey = fmt.format(cut);
        for (const prefix of (resp && resp.prefixes) || []) {
          const key = prefix.replace("backups-firestore/", "").replace("/", "");
          if (/^\d{4}-\d{2}-\d{2}$/.test(key) && key < cutKey) {
            await bucket.deleteFiles({ prefix });
            console.log(`[Backup] Borrado backup viejo ${prefix}`);
          }
        }
      } catch (e) { console.error("[Backup] No se pudieron borrar backups viejos:", e.message); }
      await admin.firestore().doc(`artifacts/${DEFAULT_APP_ID}/settings/lastBackup`).set({
        at: admin.firestore.FieldValue.serverTimestamp(), path: outputUriPrefix, ok: true,
      }, { merge: true });
      return { ok: true, path: outputUriPrefix };
    } catch (e) {
      console.error('[Backup] Error:', e.message);
      await admin.firestore().doc(`artifacts/${DEFAULT_APP_ID}/settings/lastBackup`).set({
        at: admin.firestore.FieldValue.serverTimestamp(), ok: false, error: e.message,
      }, { merge: true }).catch(() => {});
      return { ok: false, error: e.message };
    }
  });

// ──────────────────────────────────────────────────────────────────────────────
// 5e) RECORDATORIO AUTOMÁTICO DE CUOTA (10:00 Argentina, 2 días antes del recargo)
// ──────────────────────────────────────────────────────────────────────────────
// Le escribe solo a quien tiene el abono del mes SIN pagar y no mandó un
// comprobante que esté en revisión. Usa el día y el % de recargo de
// Configuración. Se manda una sola vez por mes y alumno. Se apaga desde
// Configuración ("Recordatorio automático de cuota").
exports.scheduledPaymentReminder = functions
  .runWith({ timeoutSeconds: 120, memory: "256MB" })
  .pubsub.schedule('0 10 * * *')
  .timeZone(TZ)
  .onRun(async () => {
    const db = admin.firestore();
    const appId = DEFAULT_APP_ID;
    try {
      const rulesSnap = await db.doc(`artifacts/${appId}/settings/business`).get();
      const rules = rulesSnap.exists ? rulesSnap.data() : {};
      if (Number(rules.autoPaymentReminder ?? 1) !== 1) return { skipped: 'desactivado' };
      const surchargeDay = Math.min(28, Math.max(1, Number(rules.lateSurchargeDay) || 9));
      const pct = Number(rules.lateSurchargePercent ?? 10);
      const lastFreeDay = Math.max(1, surchargeDay - 1);
      const reminderDay = Math.max(1, surchargeDay - 2);

      const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
      const today = fmt.format(new Date());
      const ym = today.slice(0, 7);
      if (Number(today.slice(8, 10)) !== reminderDay) return { skipped: 'no es el día' };

      const logRef = db.doc(`artifacts/${appId}/paymentReminderLog/${ym}`);
      const logSnap = await logRef.get();
      const already = new Set((logSnap.exists && logSnap.data().sentTo) || []);

      const unpaidSnap = await db.collection(`artifacts/${appId}/payments`)
        .where('isPaidForPackage', '==', false).get();
      const studentIds = new Set();
      unpaidSnap.forEach(d => {
        const p = d.data();
        if (p.paymentMethod !== 'monthly_package_payment') return;
        if (String(p.periodStartDate || '').slice(0, 7) !== ym) return;
        if (p.studentId) studentIds.add(p.studentId);
      });

      const monthName = new Date(`${ym}-15T12:00:00`).toLocaleDateString('es-AR', { month: 'long', timeZone: TZ });
      const sent = [];
      for (const sid of studentIds) {
        if (already.has(sid)) continue;
        const stSnap = await db.doc(`artifacts/${appId}/students/${sid}`).get();
        if (!stSnap.exists) continue;
        const st = stSnap.data();
        if (st.isArchived === true) continue;
        const pending = await db.collection(`artifacts/${appId}/students/${sid}/receipts`)
          .where('status', '==', 'pending').limit(1).get();
        if (!pending.empty) continue;

        const first = String(st.name || st.fullName || '').trim().split(' ')[0];
        const nombre = first ? first.charAt(0).toUpperCase() + first.slice(1) : '';
        const text = `Hola${nombre ? ' ' + nombre : ''}! Te recordamos que la cuota de ${monthName} se paga sin recargo hasta el día ${lastFreeDay}. Desde el ${surchargeDay} se suma un ${pct}%. Podés transferir y subir el comprobante desde la app del estudio. ¡Gracias!`;

        await db.collection(`artifacts/${appId}/studentMessages/${sid}/messages`).add({
          text, createdAt: admin.firestore.FieldValue.serverTimestamp(),
          author: 'automático', type: 'direct', auto: 'payment-reminder',
          studentId: sid, studentName: st.name || st.fullName || '',
        });

        try {
          const tokSnap = await db.collection(`artifacts/${appId}/students/${sid}/deviceTokens`).where('enabled', '==', true).get();
          const tokens = tokSnap.docs.map(d => d.data()?.token).filter(Boolean);
          if (tokens.length) {
            const url = `https://estudiosandrapaloschi.web.app/#/checkin?a=${appId}`;
            await admin.messaging().sendEachForMulticast({
              tokens,
              notification: { title: 'Estudio de Canto Sandra Paloschi', body: text },
              data: { url },
              webpush: { headers: { Urgency: 'high' }, notification: { title: 'Estudio de Canto Sandra Paloschi', body: text, icon: '/icon-192.png', badge: '/icon-32.png', tag: 'cuota' }, fcmOptions: { link: url } },
            });
          }
        } catch (e) { console.warn('[PaymentReminder] push', sid, e.message); }
        sent.push(sid);
      }

      if (sent.length) {
        await logRef.set({ sentTo: admin.firestore.FieldValue.arrayUnion(...sent), lastRunAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      }
      console.log(`[PaymentReminder] ${ym}: enviados ${sent.length} de ${studentIds.size}`);
      return { sent: sent.length };
    } catch (e) {
      console.error('[PaymentReminder] Error:', e.message);
      return { error: e.message };
    }
  });

// ──────────────────────────────────────────────────────────────────────────────
// 5a-2) AVISO DE SERVICIOS FIJOS SIN PAGAR (luz, gas, teléfono, cable, etc.)
// ──────────────────────────────────────────────────────────────────────────────
// El pago de un servicio fijo se registra como un egreso normal
// (artifacts/{appId}/expenses) con fixedPaymentTemplateId apuntando a la
// plantilla -- "pagado este mes" simplemente significa "existe un egreso con
// esa referencia y fecha de este mes", no hace falta una colección aparte
// para el estado mes a mes. Compartido entre el aviso automático diario y el
// botón de prueba manual del panel.
async function _getUnpaidFixedPaymentTemplates(db, appId, periodKey) {
  const templatesSnap = await db.collection(`artifacts/${appId}/fixedPayments`)
    .where('isActive', '==', true).get();
  if (templatesSnap.empty) return [];

  const paidSnap = await db.collection(`artifacts/${appId}/expenses`)
    .where('date', '>=', `${periodKey}-01`)
    .where('date', '<=', `${periodKey}-31`)
    .get();
  const paidTemplateIds = new Set(
    paidSnap.docs.map(d => d.data()?.fixedPaymentTemplateId).filter(Boolean)
  );

  return templatesSnap.docs.filter(d => !paidTemplateIds.has(d.id));
}

exports.checkUnpaidFixedPayments = functions.pubsub
  .schedule('0 10 * * *')
  .timeZone(TZ)
  .onRun(async () => {
    const appId = DEFAULT_APP_ID;
    const db = admin.firestore();
    try {
      const today = todayKey();
      const dayOfMonth = parseInt(today.slice(8, 10), 10);
      const periodKey = today.slice(0, 7); // YYYY-MM

      const settingsSnap = await db.doc(`artifacts/${appId}/fixedPaymentSettings/config`).get();
      const notifyDay = settingsSnap.exists ? (Number(settingsSnap.data()?.notifyDay) || 10) : 10;
      if (dayOfMonth < notifyDay) {
        console.log(`[FixedPayments] Día ${dayOfMonth} < ${notifyDay}, todavía no corresponde avisar.`);
        return { skipped: true, reason: 'before_notify_day' };
      }

      const unpaid = await _getUnpaidFixedPaymentTemplates(db, appId, periodKey);
      if (!unpaid.length) {
        console.log('[FixedPayments] Todos los servicios activos están pagados este mes.');
        return { sent: 0, unpaid: 0 };
      }

      // No re-avisar de algo que ya se avisó en este mismo período.
      const toNotify = [];
      for (const tDoc of unpaid) {
        const logSnap = await db.doc(`artifacts/${appId}/fixedPaymentReminderLog/${tDoc.id}_${periodKey}`).get();
        if (!logSnap.exists) toNotify.push(tDoc);
      }
      if (!toNotify.length) {
        console.log('[FixedPayments] Ya se había avisado de todos los pendientes este período.');
        return { sent: 0, unpaid: unpaid.length, alreadyNotified: true };
      }

      const tokensSnap = await db.collection(`artifacts/${appId}/adminTokens`).get();
      const tokens = tokensSnap.docs.map(d => d.data()?.token || d.id).filter(t => t && t.length > 20);
      if (!tokens.length) {
        console.log('[FixedPayments] Sin tokens de admin registrados.');
        return { sent: 0, unpaid: toNotify.length, reason: 'no_tokens' };
      }

      const names = toNotify.map(d => d.data()?.name || 'Servicio').join(', ');
      const title = '⚠️ Servicios sin pagar';
      const body = `${names} — todavía ${toNotify.length === 1 ? 'no está pagado' : 'no están pagados'} este mes.`;
      const adminUrl = 'https://estudiosandrapaloschi.web.app/';

      const result = await admin.messaging().sendEachForMulticast({
        tokens,
        notification: { title, body },
        data: { url: adminUrl },
        webpush: {
          headers: { Urgency: "high" },
          notification: {
            title, body,
            icon: '/icon-192-inverted.png',
            badge: '/icon-32-inverted.png',
            tag: 'servicios-sin-pagar',
          },
          fcmOptions: { link: adminUrl },
        },
      });

      const batch = db.batch();
      toNotify.forEach(tDoc => {
        batch.set(db.doc(`artifacts/${appId}/fixedPaymentReminderLog/${tDoc.id}_${periodKey}`), {
          notifiedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
      });
      await batch.commit();

      console.log(`[FixedPayments] unpaid=${toNotify.length} sent=${result.successCount}/${tokens.length}`);
      return { sent: result.successCount, unpaid: toNotify.length };
    } catch (e) {
      console.error('[FixedPayments] Error:', e.message);
      return { error: e.message };
    }
  });

// Botón "probar notificación" del panel de Fijos -- dispara un push real de
// una: ignora el día configurado y el registro anti-spam (así se puede
// probar las veces que haga falta), y si no hay nada pendiente igual manda
// un aviso de prueba en vez de quedarse callado, para poder confirmar que la
// entrega en sí funciona sin depender de tener un servicio sin pagar a mano.
exports.testFixedPaymentsPush = functions.https.onCall(async (data, context) => {
  assertC(context.auth && context.auth.token && context.auth.token.email, "No autenticado.");
  assertC(ALLOWED_EMAILS.has(context.auth.token.email), "No autorizado.");

  const appId = String(data?.appId || DEFAULT_APP_ID);
  const db = admin.firestore();
  const periodKey = todayKey().slice(0, 7);

  const tokensSnap = await db.collection(`artifacts/${appId}/adminTokens`).get();
  const tokens = tokensSnap.docs.map(d => d.data()?.token || d.id).filter(t => t && t.length > 20);
  assertC(tokens.length > 0, "No tenés notificaciones activadas en este dispositivo todavía.");

  const unpaid = await _getUnpaidFixedPaymentTemplates(db, appId, periodKey);
  const adminUrl = 'https://estudiosandrapaloschi.web.app/';
  const title = unpaid.length ? '⚠️ Servicios sin pagar (prueba)' : '🔔 Prueba de notificación';
  const body = unpaid.length
    ? `${unpaid.map(d => d.data()?.name || 'Servicio').join(', ')} — esto es lo que recibirías si ya tocara avisar.`
    : 'Esto es una prueba -- por ahora no tenés ningún servicio fijo sin pagar este mes.';

  const result = await admin.messaging().sendEachForMulticast({
    tokens,
    notification: { title, body },
    data: { url: adminUrl },
    webpush: {
      headers: { Urgency: "high" },
      notification: {
        title, body,
        icon: '/icon-192-inverted.png',
        badge: '/icon-32-inverted.png',
        tag: 'servicios-sin-pagar-test',
      },
      fcmOptions: { link: adminUrl },
    },
  });

  return { sent: result.successCount, total: tokens.length, unpaid: unpaid.length };
});

// ──────────────────────────────────────────────────────────────────────────────
// 5b) FACTURACIÓN ELECTRÓNICA AFIP (Monotributista — Factura C)
// ──────────────────────────────────────────────────────────────────────────────
// Configurar antes del primer uso (functions.config() ya no existe):
//   firebase functions:secrets:set AFIP_CUIT        (ej. 20123456789)
//   firebase functions:secrets:set AFIP_CERT --data-file cert.pem
//   firebase functions:secrets:set AFIP_KEY  --data-file private.key
//   firebase functions:secrets:set AFIP_PTO_VTA     (ej. 1)
//   firebase functions:secrets:set AFIP_PRODUCCION  (true / false)
// ──────────────────────────────────────────────────────────────────────────────
exports.emitirFactura = functions
  .runWith({ timeoutSeconds: 120, memory: "256MB", secrets: ["AFIP_CUIT", "AFIP_CERT", "AFIP_KEY", "AFIP_PTO_VTA", "AFIP_PRODUCCION"] })
  .https.onCall(async (data, context) => {
    // Solo usuarios autenticados y autorizados
    if (!context.auth) {
      throw new functions.https.HttpsError("unauthenticated", "No autenticado.");
    }
    // Antes alcanzaba con "tener sesión", y el portal público abre una
    // sesión anónima para cualquier visitante: cualquiera podía emitir
    // comprobantes reales con el CUIT del estudio. Solo staff.
    if (!isStaffContext(context)) {
      throw new functions.https.HttpsError("permission-denied", "No autorizado.");
    }

    const CUIT      = (process.env.AFIP_CUIT || "").trim();
    const cert      = process.env.AFIP_CERT || "";
    const key       = process.env.AFIP_KEY || "";
    const ptoVta    = parseInt((process.env.AFIP_PTO_VTA || "1").trim(), 10) || 1;
    const esProduccion = (process.env.AFIP_PRODUCCION || "").trim() === "true";

    if (!CUIT || !cert || !key) {
      throw new functions.https.HttpsError(
        "failed-precondition",
        "AFIP no configurado. Faltan los secretos AFIP_CUIT, AFIP_CERT y AFIP_KEY."
      );
    }

    const Afip = require("@afipsdk/afip.js");
    const afip = new Afip({
      CUIT,
      cert,
      key,
      production: esProduccion,
      res_dir: "/tmp/afip_res",
    });

    const {
      tipoComprobante = 11, // 11 = Factura C (monotributista)
      concepto       = 2,   // 2 = Servicios
      docTipo,              // 96=DNI, 80=CUIT, 99=Consumidor Final
      docNro,               // número del receptor (0 si consumidor final)
      nombreReceptor,
      importeTotal,
    } = data;

    try {
      // Obtener último número de comprobante
      const lastVoucher = await afip.ElectronicBilling.getLastVoucher(ptoVta, tipoComprobante);
      const cbteNro     = lastVoucher + 1;

      const now   = new Date();
      const fecha = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2,"0")}${String(now.getDate()).padStart(2,"0")}`;

      const voucher = {
        CantReg:    1,
        PtoVta:     ptoVta,
        CbteTipo:   tipoComprobante,
        Concepto:   concepto,
        DocTipo:    docTipo || 99,   // 99 = Consumidor Final
        DocNro:     docNro  || 0,
        CbteDesde:  cbteNro,
        CbteHasta:  cbteNro,
        CbteFch:    parseInt(fecha),
        ImpTotal:   importeTotal,
        ImpTotConc: 0,
        ImpNeto:    importeTotal,
        ImpOpEx:    0,
        ImpIVA:     0,
        ImpTrib:    0,
        FchServDesde: fecha,
        FchServHasta: fecha,
        FchVtoPago:   fecha,
        MonId:      "PES",
        MonCotiz:   1,
      };

      const result = await afip.ElectronicBilling.createVoucher(voucher);

      return {
        ok:          true,
        cae:         result.CAE,
        caeFchVto:   result.CAEFchVto,
        nroFactura:  cbteNro,
        ptoVta,
        tipoComprobante,
        fecha:       `${String(now.getDate()).padStart(2,"0")}/${String(now.getMonth()+1).padStart(2,"0")}/${now.getFullYear()}`,
        nombreReceptor,
        importeTotal,
        produccion:  esProduccion,
      };
    } catch (e) {
      console.error("[AFIP] Error:", e.message);
      throw new functions.https.HttpsError("internal", "Error AFIP: " + e.message);
    }
  });
