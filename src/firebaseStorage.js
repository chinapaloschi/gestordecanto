// Storage aparte de firebaseConfig.js: así el SDK de Storage (~130 KB) no
// se descarga al abrir la app, solo cuando se usa (subir comprobante, foto,
// audio, material...).
import { getStorage } from "firebase/storage";
import { app } from "./firebaseConfig.js";

export const storage = getStorage(app, "gs://nuevaclase-135ec.firebasestorage.app");
