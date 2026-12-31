import "dotenv/config";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { app } from "../src/app.js";

const prisma = new PrismaClient();
const LOCAL_ID = 22;
const PREFIJO = "TEST-CIERRE-6.1-";
const creados = [];
const codigosCreados = new Set();
const usuariosCreados = [];
let servidor = null;
let baseUrl = "";
let adminToken = "";
let admin2Token = "";
let admin2Id = 0;
let admin2Nombre = "Admin Pruebas 2";
let empToken = "";
let emp2Token = "";
let emp2Id = 0;
let adminId = 0;
let inventarioSemillaActivo = null;

async function pedir(path, { method, token = adminToken, body } = {}) {
  const resp = await fetch(`${baseUrl}${path}`, {
    method: method || (body ? "POST" : "GET"),
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
  const ct = resp.headers.get("content-type") || "";
  const contenido = ct.includes("spreadsheetml") ? Buffer.from(await resp.arrayBuffer()) : await resp.text();
  let json = null;
  if (typeof contenido === "string") { try { json = JSON.parse(contenido); } catch { json = contenido; } }
  return { status: resp.status, body: json, buffer: typeof contenido !== "string" ? contenido : null };
}

async function limpiar() {
  const temporales = await prisma.inventario.findMany({
    where: { OR: [{ nombre: { startsWith: "TEST-CIERRE-6.1-" } }, { nombre: { startsWith: "TEST-ANALITICA-5.1-" } }] },
    select: { id: true },
  });
  const ids = [...new Set([...creados.splice(0), ...temporales.map((x) => x.id)])];
  for (const id of ids) {
    await prisma.informeCierre.deleteMany({ where: { inventarioId: id } });
    await prisma.escaneo.deleteMany({ where: { inventarioId: id } });
    await prisma.escaneoNovedad.deleteMany({ where: { inventarioId: id } });
    await prisma.inventarioProducto.deleteMany({ where: { inventarioId: id } });
    await prisma.sesionZona.deleteMany({ where: { zona: { inventarioId: id } } });
    await prisma.zona.deleteMany({ where: { inventarioId: id } });
    await prisma.clasificacionCodigo.deleteMany({ where: { inventarioId: id } });
    await prisma.identificacionCodigo.deleteMany({ where: { inventarioId: id } });
    await prisma.inventario.deleteMany({ where: { id } });
  }
  const zonasTemp = await prisma.zona.findMany({
    where: { localId: LOCAL_ID, numero: { in: [998, 999] } },
    select: { id: true },
  });
  if (zonasTemp.length) {
    const zIds = zonasTemp.map((z) => z.id);
    await prisma.sesionZona.deleteMany({ where: { zonaId: { in: zIds } } });
    await prisma.zona.deleteMany({ where: { id: { in: zIds } } });
  }
  if (codigosCreados.size) {
    await prisma.producto.deleteMany({ where: { codigoBarras: { in: [...codigosCreados] } } });
    codigosCreados.clear();
  }
  if (usuariosCreados.length) {
    await prisma.usuario.deleteMany({ where: { id: { in: usuariosCreados.splice(0) } } });
  }
  if (inventarioSemillaActivo) {
    const inv = await prisma.inventario.findUnique({ where: { id: inventarioSemillaActivo } });
    if (inv && inv.estado !== "ACTIVO" && !(await prisma.informeCierre.findUnique({ where: { inventarioId: inv.id } }))) {
      await prisma.inventario.update({ where: { id: inv.id }, data: { estado: "ACTIVO" } });
    }
  }
}

async function nuevoEscenario(nombre) {
  // Un solo inventario ACTIVO por local, igual que en producción.
  await prisma.inventario.updateMany({
    where: { localId: LOCAL_ID, estado: "ACTIVO" },
    data: { estado: "CERRADO" },
  });
  const base = Date.now() + 1000000 + creados.length * 10000;
  const inv = await prisma.inventario.create({
    data: {
      localId: LOCAL_ID,
      nombre: `${PREFIJO}${nombre}`,
      estado: "ACTIVO",
      creadoPorId: adminId,
      fechaInventario: new Date(base),
    },
  });
  creados.push(inv.id);
  const zona = await prisma.zona.create({
    data: { localId: LOCAL_ID, inventarioId: inv.id, numero: 999, nombre: "Zona prueba cierre" },
  });
  return { inv, zona };
}

async function codigo(inv, zona, codigoBarras, existencia, conteos, atributos = {}) {
  codigosCreados.add(codigoBarras);
  const prod = await prisma.producto.upsert({
    where: { codigoBarras },
    update: { descripcion: atributos.descripcion || codigoBarras },
    create: { codigoBarras, descripcion: atributos.descripcion || codigoBarras },
  });
  const ip = await prisma.inventarioProducto.create({
    data: {
      inventarioId: inv.id, productoId: prod.id, existenciaInicial: existencia,
      descriptoresCargados: true, ...atributos,
    },
  });
  for (let i = 0; i < conteos; i++) {
    await prisma.escaneo.create({
      data: {
        inventarioId: inv.id, inventarioProductoId: ip.id, usuarioId: adminId,
        zonaId: zona.id, codigoLeido: codigoBarras, cantidad: 1,
      },
    });
  }
  return ip;
}

async function novedad(inv, zona, codigoBarras, cantidad, identificar = null) {
  if (identificar) {
    await prisma.identificacionCodigo.create({
      data: {
        inventarioId: inv.id, codigoBarras, identificadoPor: adminId,
        modalidad: "manual", ...identificar,
      },
    });
  }
  for (let i = 0; i < cantidad; i++) {
    await prisma.escaneoNovedad.create({
      data: {
        inventarioId: inv.id, zonaId: zona.id, usuarioId: adminId,
        codigoLeido: codigoBarras, posicion: i + 1,
      },
    });
  }
}

async function confirmar(inv, codigoBarras, cantidad) {
  return prisma.clasificacionCodigo.create({
    data: {
      inventarioId: inv.id, codigoBarras, clasificacion: "SOBRANTE_PROPIO",
      cantidad, usuarioId: adminId,
    },
  });
}

async function sesionActiva(usuarioId, zonaId) {
  return prisma.sesionZona.create({ data: { usuarioId, zonaId, estado: "ACTIVA" } });
}

before(async () => {
  await limpiar();
  inventarioSemillaActivo = (await prisma.inventario.findFirst({
    where: { estado: "ACTIVO", localId: LOCAL_ID }, orderBy: { fechaInventario: "desc" }, select: { id: true },
  }))?.id || null;
  servidor = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  baseUrl = `http://127.0.0.1:${servidor.address().port}`;
  const admin = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ correo: "admin.pruebas@benmoga.test", password: "Pruebas123*" }),
  });
  assert.equal(admin.status, 200);
  const a = await admin.json();
  adminToken = a.token;
  adminId = a.usuario.id;
  const emp = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ correo: "operario1@benmoga.test", password: "Pruebas123*" }),
  });
  empToken = (await emp.json()).token;
  const emp2 = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ correo: "operario2@benmoga.test", password: "Pruebas123*" }),
  });
  const e2 = await emp2.json();
  emp2Token = e2.token;
  emp2Id = e2.usuario.id;
  const admin2 = await prisma.usuario.create({
    data: {
      nombre: admin2Nombre,
      correo: `admin2.cierre.${Date.now()}@benmoga.test`,
      passwordHash: await bcrypt.hash("Pruebas123*", 10),
      rol: "ADMINISTRADORA",
    },
  });
  admin2Id = admin2.id;
  usuariosCreados.push(admin2.id);
  const login2 = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ correo: admin2.correo, password: "Pruebas123*" }),
  });
  assert.equal(login2.status, 200);
  admin2Token = (await login2.json()).token;
});

after(async () => {
  await limpiar();
  if (servidor) {
    servidor.closeAllConnections?.();
    await new Promise((resolve) => servidor.close(resolve));
  }
  await prisma.$disconnect();
});

test("inventario sin diferencias: resumen en cero y cierre permitido", async () => {
  const { inv, zona } = await nuevoEscenario("exacto");
  await codigo(inv, zona, "7990000001011", 2, 2, { referencia: "REF-OK", descripcion: "Exacto" });
  const previa = await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`);
  assert.equal(previa.status, 200);
  assert.equal(previa.body.inventario.id, inv.id);
  assert.equal(previa.body.resumen.faltantes, 0);
  assert.equal(previa.body.resumen.sobrantes, 0);
  assert.equal(previa.body.porReferencia.length, 0);
  assert.equal(previa.body.puedeFinalizar, true);
  assert.equal((await prisma.inventario.findUnique({ where: { id: inv.id } })).estado, "ACTIVO");
});

test("faltantes con existencia y cero escaneos + sobrantes parcialmente confirmados", async () => {
  const { inv, zona } = await nuevoEscenario("faltantes-y-confirmados");
  await codigo(inv, zona, "7990000001021", 3, 0, { referencia: "REF-F", descripcion: "Sin conteo" });
  await codigo(inv, zona, "7990000001022", 1, 4, { referencia: "REF-S", descripcion: "Sobrante 3" });
  await confirmar(inv, "7990000001022", 2);
  const d = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(d.resumen.faltantes, 3);
  assert.equal(d.resumen.sobrantes, 3);
  assert.equal(d.resumen.sobrantesConfirmados, 2);
  assert.equal(d.resumen.sobrantesPendientes, 1);
  const c1 = d.porCodigo.find((c) => c.codigoBarras === "7990000001021");
  assert.equal(c1.faltante, 3);
  assert.equal(c1.estadoCuantitativo, "SIN CONTEO");
  assert.equal(d.porReferencia.length, 2);
});

test("referencia con diferencias mixtas y diferencia neta cero no aparece como OK", async () => {
  const { inv, zona } = await nuevoEscenario("mixtas-neta-cero");
  const ref = "REF-MIXTA-61";
  await codigo(inv, zona, "7990000001031", 3, 8, { referencia: ref, descripcion: "A" });
  await codigo(inv, zona, "7990000001032", 3, 0, { referencia: ref, descripcion: "B" });
  await codigo(inv, zona, "7990000001033", 2, 0, { referencia: ref, descripcion: "C" });
  const d = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  const r = d.porReferencia.find((x) => x.referencia === ref);
  assert.ok(r);
  assert.equal(r.existencia, 8);
  assert.equal(r.contado, 8);
  assert.equal(r.diferenciaNeta, 0);
  assert.equal(r.faltantes, 5);
  assert.equal(r.sobrantes, 5);
  assert.equal(r.estado, "DIFERENCIAS MIXTAS");
  assert.equal(r.codigos, 3);
});

test("N/A sin identificar e identificado: unidades y códigos separados sin duplicar", async () => {
  const { inv, zona } = await nuevoEscenario("na");
  await novedad(inv, zona, "7990000001041", 2, {
    referencia: "REF-NA-ID", descripcion: "Identificado", detalle1: "XL", detalle2: "AZUL",
  });
  await novedad(inv, zona, "7990000001042", 1);
  const d = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(d.resumen.naIdentificados, 1);
  assert.equal(d.resumen.naSinIdentificar, 1);
  assert.equal(d.resumen.unidadesNaIdentificados, 2);
  assert.equal(d.resumen.unidadesNaSinIdentificar, 1);
  assert.equal(d.resumen.sobrantes, 3);
  assert.equal(d.resumen.sobrantesConfirmados, 0, "N/A no es sobrante verdadero sin confirmación");
  const id = d.porCodigo.find((c) => c.codigoBarras === "7990000001041");
  assert.equal(id.estadoIdentificacion, "N/A IDENTIFICADO");
  assert.equal(id.detalle1, "XL");
  assert.equal(id.zonas, "999");
  const sin = d.porCodigo.find((c) => c.codigoBarras === "7990000001042");
  assert.equal(sin.estadoIdentificacion, "N/A SIN IDENTIFICAR");
  assert.equal(sin.referencia, "7990000001042");
});

test("corrección de lecturas actualiza la vista previa sin cerrar ni borrar", async () => {
  const { inv, zona } = await nuevoEscenario("correccion");
  await codigo(inv, zona, "7990000001051", 2, 4, { referencia: "REF-C" });
  let d = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(d.resumen.sobrantes, 2);
  const lectura = await prisma.escaneo.findFirst({ where: { inventarioId: inv.id, codigoLeido: "7990000001051" } });
  assert.equal((await pedir(`/api/escaneos/${lectura.id}?tipo=escaneo`, { method: "DELETE" })).status, 200);
  d = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(d.resumen.sobrantes, 1);
  assert.equal(d.inventario.estado, "ACTIVO");
});

test("confirmaciones inconsistentes (exceso y sin lecturas) generan advertencias y bloquean el cierre", async () => {
  const { inv, zona } = await nuevoEscenario("inconsistencias");
  await codigo(inv, zona, "7990000001061", 1, 4, { referencia: "REF-INC" });
  const conf = await confirmar(inv, "7990000001061", 3);
  const lecturas = await prisma.escaneo.findMany({ where: { inventarioId: inv.id, codigoLeido: "7990000001061" }, take: 2 });
  for (const l of lecturas) await prisma.escaneo.delete({ where: { id: l.id } });
  await confirmar(inv, "7990000001062", 1);
  const d = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(d.puedeFinalizar, false);
  assert.ok(d.advertencias.some((a) => a.tipo === "exceso_confirmado"));
  assert.ok(d.advertencias.some((a) => a.tipo === "sin_lecturas"));
  const fin = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  });
  assert.equal(fin.status, 409);
  assert.equal((await prisma.inventario.findUnique({ where: { id: inv.id } })).estado, "ACTIVO");
  assert.ok(await prisma.clasificacionCodigo.findUnique({ where: { id: conf.id } }), "no se eliminan registros");
});

test("empleado no accede a vista previa, cierre ni informe; tiendas e inventarios aislados", async () => {
  const { inv } = await nuevoEscenario("permisos");
  assert.equal((await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`, { token: empToken })).status, 403);
  assert.equal((await pedir("/api/cierre/finalizar", { method: "POST", token: empToken, body: { inventarioId: inv.id, localId: LOCAL_ID } })).status, 403);
  assert.equal((await pedir(`/api/cierre/informe/${inv.id}`, { token: empToken })).status, 403);
  assert.equal((await pedir("/api/cierre/vista-previa?localId=99999999")).status, 404);
  assert.equal((await pedir("/api/cierre/vista-previa?localId=abc")).status, 400);
  const otraTienda = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: 4, confirmarNovedadesPendientes: true },
  });
  assert.equal(otraTienda.status, 403);
});

test("sesiones activas y novedades pendientes: bloqueo, confirmación expresa y conservación en el informe", async () => {
  const { inv, zona } = await nuevoEscenario("novedades-pendientes");
  await codigo(inv, zona, "7990000001071", 1, 3, { referencia: "REF-P" });
  await novedad(inv, zona, "7990000001072", 1);
  const sesion = await sesionActiva(adminId, zona.id);
  const conSesion = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  });
  assert.equal(conSesion.status, 409);
  await prisma.sesionZona.delete({ where: { id: sesion.id } });

  const sinConfirmar = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID },
  });
  assert.equal(sinConfirmar.status, 409);

  const fin = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  });
  assert.equal(fin.status, 200);
  const historico = await pedir(`/api/cierre/informe/${inv.id}`);
  assert.equal(historico.status, 200);
  assert.equal(historico.body.datos.resumen.sobrantesPendientes, 3, "2 del código con faltantes + 1 N/A");
  assert.equal(historico.body.datos.resumen.naSinIdentificar, 1);
  const invDb = await prisma.inventario.findUnique({ where: { id: inv.id } });
  assert.equal(invDb.estado, "CERRADO");
  assert.ok(invDb.fechaCierre);
  assert.equal(invDb.cerradoPorId, adminId);
  const dup = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  });
  assert.equal(dup.status, 409);
});

test("cierre concurrente: rechazo de duplicados, bloqueo de escrituras y protección del historial", async () => {
  const { inv, zona } = await nuevoEscenario("concurrencia");
  await codigo(inv, zona, "7990000001081", 1, 3, { referencia: "REF-CONC" });
  await confirmar(inv, "7990000001081", 2);
  const [a, b] = await Promise.allSettled([
    pedir("/api/cierre/finalizar", {
      method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
    }),
    pedir("/api/cierre/finalizar", {
      method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
    }),
  ]);
  const estados = [a, b].map((x) => x.status === "fulfilled" ? x.value.status : "error").sort();
  assert.equal(estados[0], 200);
  assert.equal(estados[1], 409);
  assert.equal(await prisma.informeCierre.count({ where: { inventarioId: inv.id } }), 1);

  const ses = await sesionActiva(adminId, zona.id);
  assert.equal((await pedir("/api/escaneos", { method: "POST", body: { codigoBarras: "7990000001081" } })).status, 409);
  await prisma.sesionZona.delete({ where: { id: ses.id } });
  const lectura = await prisma.escaneo.findFirst({ where: { inventarioId: inv.id } });
  assert.equal((await pedir(`/api/escaneos/${lectura.id}?tipo=escaneo`, { method: "DELETE" })).status, 409);
  assert.equal((await pedir("/api/escaneos/sobrantes", { method: "POST", body: { inventarioId: inv.id, codigoBarras: "7990000001081", cantidad: 1 } })).status, 409);
  assert.equal((await pedir("/api/escaneos/identificar", { method: "POST", body: { inventarioId: inv.id, codigoBarras: "7990000001081", referencia: "X" } })).status, 409);
  assert.equal((await pedir(`/api/inventarios/${inv.id}/reiniciar-escaneos`, { method: "POST" })).status, 409);
  assert.equal((await pedir(`/api/inventarios/${inv.id}/activar`, { method: "PATCH" })).status, 409);
  assert.equal((await pedir(`/api/inventarios/${inv.id}?confirmar=SI`, { method: "DELETE" })).status, 409);

  const antes = JSON.stringify((await pedir(`/api/cierre/informe/${inv.id}`)).body.datos);
  const { inv: inv2 } = await nuevoEscenario("posterior");
  assert.equal((await pedir(`/api/inventarios/${inv2.id}/activar`, { method: "PATCH" })).status, 200);
  assert.equal(JSON.stringify((await pedir(`/api/cierre/informe/${inv.id}`)).body.datos), antes);
});

test("Excel normal y definitivo: hojas originales + 4 hojas de cierre y totales coincidentes", async () => {
  const { inv, zona } = await nuevoEscenario("excel");
  await codigo(inv, zona, "7990000001091", 2, 5, { referencia: "REF-X", descripcion: "Sobrante 3", detalle1: "M", detalle2: "NEGRO" });
  await codigo(inv, zona, "7990000001092", 3, 0, { referencia: "REF-X", descripcion: "Faltante 3" });
  await confirmar(inv, "7990000001091", 2);
  const fin = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  });
  assert.equal(fin.status, 200);
  const web = (await pedir(`/api/cierre/informe/${inv.id}`)).body.datos;
  const resp = await pedir(`/api/inventarios/${inv.id}/reporte.xlsx`);
  assert.equal(resp.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(resp.buffer);
  const nombres = wb.worksheets.map((w) => w.name);
  const nuevas = ["Resumen de cierre", "Por referencia", "Faltantes", "Sobrantes"];
  assert.ok(nombres.length >= 7);
  assert.deepEqual(nombres.slice(-4), nuevas);
  const sRes = wb.getWorksheet("Resumen de cierre");
  const valores = {};
  sRes.eachRow((fila) => { valores[String(fila.getCell(1).value || "")] = fila.getCell(2).value; });
  assert.equal(valores["Faltantes"], web.resumen.faltantes);
  assert.equal(valores["Sobrantes detectados"], web.resumen.sobrantes);
  assert.equal(valores["Sobrantes confirmados"], web.resumen.sobrantesConfirmados);
  assert.equal(valores["Sobrantes pendientes"], web.resumen.sobrantesPendientes);
  assert.equal(valores["Estado del inventario"], "CERRADO");
  const sSobr = wb.getWorksheet("Sobrantes");
  assert.equal(String(sSobr.getRow(2).getCell(1).value), "7990000001091");
  assert.equal(sSobr.getRow(2).getCell(12).value, 3);
  assert.equal(sSobr.getRow(2).getCell(13).value, 2);
  assert.equal(sSobr.getRow(2).getCell(14).value, 1);
  assert.equal(wb.getWorksheet("Faltantes").getRow(2).getCell(12).value, 3);
  assert.equal(wb.getWorksheet("Por referencia").getRow(2).getCell(11).value, 0);
  assert.equal(wb.getWorksheet("Por referencia").getRow(2).getCell(12).value, "DIFERENCIAS MIXTAS");
});

test("totales de referencia incluyen códigos exactos, atributos completos, zonas de corrección y Excel consistente", async () => {
  const { inv, zona } = await nuevoEscenario("exactos-y-atributos");
  const attrs = {
    referencia: "REF-COMPLETA-61", item: "ITEM-61", detalle1: "M",
    detalle2: "NEGRO", genero: "CABALLERO", estilo: "SLIM", subGrupo: "JEANS",
  };
  await codigo(inv, zona, "7990000001101", 2, 2, { ...attrs, descripcion: "Exacto" });
  await codigo(inv, zona, "7990000001102", 3, 0, { ...attrs, descripcion: "Faltante 2" });

  // Escaneo con último dígito extra: la zona del código corregido se atribuye
  // al código real del producto, no al texto leído.
  const sesion = await sesionActiva(emp2Id, zona.id);
  const corr = await pedir("/api/escaneos", { token: emp2Token, body: { codigoBarras: "79900000011029" } });
  assert.equal(corr.status, 201);
  await prisma.sesionZona.delete({ where: { id: sesion.id } });

  const previa = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(previa.resumen.unidadesMaestra, 5);
  assert.equal(previa.resumen.unidadesEscaneadas, 3);
  assert.equal(previa.resumen.faltantes, 2);
  const ref = previa.porReferencia.find((r) => r.referencia === attrs.referencia);
  assert.ok(ref);
  assert.equal(ref.codigos, 2, "suma TODOS los códigos de la referencia, incluidos los exactos");
  assert.equal(ref.codigosAfectados, 1);
  assert.equal(ref.existencia, 5);
  assert.equal(ref.contado, 3);
  assert.equal(ref.faltantes, 2);
  const c = previa.porCodigo.find((x) => x.codigoBarras === "7990000001102");
  assert.equal(c.contado, 1);
  assert.equal(c.zonas, "999");
  for (const k of ["item", "detalle1", "detalle2", "genero", "estilo", "subGrupo"]) {
    assert.equal(c[k], attrs[k], `atributo ${k} conservado`);
  }

  const fin = await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  });
  assert.equal(fin.status, 200);
  const informe = (await pedir(`/api/cierre/informe/${inv.id}`)).body;
  const snap = informe.datos;
  assert.equal(snap.inventario.estado, "CERRADO");
  assert.ok(snap.inventario.fechaCierre);
  assert.equal(snap.inventario.cerradoPorId, adminId);
  assert.equal(snap.inventario.cerradoPor.nombre, "Admin Pruebas");
  assert.ok(snap.inventario.fechaInventario);
  assert.equal(informe.generadoEn, snap.inventario.fechaCierre);
  assert.equal(fin.body.cerradoEn, snap.inventario.fechaCierre);
  assert.equal(snap.resumen.faltantes, 2);

  const resp = await pedir(`/api/inventarios/${inv.id}/reporte.xlsx`);
  assert.equal(resp.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(resp.buffer);
  const sRes = wb.getWorksheet("Resumen de cierre");
  const valores = {};
  sRes.eachRow((f) => { valores[String(f.getCell(1).value || "")] = f.getCell(2).value; });
  assert.equal(valores["Administrador responsable"], "Admin Pruebas");
  assert.equal(valores["Estado del inventario"], "CERRADO");
  assert.equal(valores["Fecha y hora de cierre"], new Date(informe.generadoEn).toLocaleString("es-CO"));

  const sRef = wb.getWorksheet("Por referencia");
  const ultima = sRef.getRow(sRef.rowCount);
  assert.equal(ultima.getCell(1).value, "TOTAL DE REFERENCIAS AFECTADAS");
  let sumaFalt = 0;
  for (let i = 2; i < sRef.rowCount; i++) sumaFalt += Number(sRef.getRow(i).getCell(7).value || 0);
  assert.equal(ultima.getCell(7).value, sumaFalt);
  assert.equal(ultima.getCell(7).value, 2, "el subtotal incluye el código exacto de la referencia");
  assert.equal(ultima.getCell(5).value, 5);
  assert.equal(ultima.getCell(6).value, 3);
  const sFalt = wb.getWorksheet("Faltantes");
  assert.equal(String(sFalt.getRow(2).getCell(1).value), "7990000001102");
  assert.equal(sFalt.getRow(2).getCell(9).value, "JEANS");
  assert.ok((await pedir(`/api/inventarios/${inv.id}/reporte.csv`)).status === 200, "CSV de regresión");
});

test("una sola advertencia por código sin lecturas; retirar confirmaciones huérfanas permite cerrar", async () => {
  const { inv, zona } = await nuevoEscenario("un-aviso-por-codigo");
  await codigo(inv, zona, "7990000001111", 1, 1, { referencia: "REF-HUERF" });
  const confA = await confirmar(inv, "7990000001111", 1);
  const confB = await confirmar(inv, "7990000001111", 1);
  const confC = await confirmar(inv, "7990000001112", 1);
  const lectura = await prisma.escaneo.findFirst({ where: { inventarioId: inv.id } });
  await prisma.escaneo.delete({ where: { id: lectura.id } });

  const d = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  const sinLecturas = d.advertencias.filter((a) => a.tipo === "sin_lecturas");
  assert.equal(sinLecturas.length, 2, "una advertencia por código, no una por confirmación");
  assert.equal(d.advertencias.filter((a) => a.tipo === "exceso_confirmado").length, 0);
  assert.equal(d.puedeFinalizar, false);
  assert.equal((await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  })).status, 409);

  for (const c of [confA, confB, confC]) {
    assert.equal((await pedir(`/api/escaneos/sobrantes/${c.id}`, { method: "DELETE" })).status, 200);
  }
  const limpio = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(limpio.advertencias.length, 0);
  assert.equal((await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  })).status, 200);
});

test("zonas compartidas: sesión activa bloquea el cierre con el mismo criterio en listado y actividad", async () => {
  const { inv, zona } = await nuevoEscenario("zona-compartida");
  await codigo(inv, zona, "7990000001131", 1, 1, { referencia: "REF-ZC" });
  const compartida = await prisma.zona.create({
    data: { localId: LOCAL_ID, inventarioId: null, numero: 998, nombre: "Zona compartida prueba" },
  });
  const listado = (await pedir(`/api/zonas?localId=${LOCAL_ID}`)).body;
  assert.ok(listado.zonas.some((z) => z.id === compartida.id), "listado usa el mismo criterio que cierre");

  // Sesión finalizada de un inventario anterior: no debe bloquear el actual.
  const antes = new Date(new Date(inv.fechaInventario).getTime() - 3600000);
  await prisma.sesionZona.create({
    data: { usuarioId: emp2Id, zonaId: compartida.id, estado: "FINALIZADA", inicio: antes, fin: antes },
  });
  let previa = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(previa.zonas.sesionesActivas, 0);
  assert.equal(previa.puedeFinalizar, true);

  const sesion = await prisma.sesionZona.create({
    data: { usuarioId: emp2Id, zonaId: compartida.id, estado: "ACTIVA" },
  });
  const actividad = (await pedir(`/api/zonas/actividad?localId=${LOCAL_ID}`)).body;
  assert.ok(actividad.sesiones.some((s) => s.id === sesion.id));
  previa = (await pedir(`/api/cierre/vista-previa?localId=${LOCAL_ID}`)).body;
  assert.equal(previa.zonas.sesionesActivas, 1);
  assert.equal(previa.puedeFinalizar, false);
  assert.ok(previa.bloqueos.some((b) => b.includes("sesiones")));
  assert.equal((await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  })).status, 409);

  // Finalizar la sesión con el endpoint protegido desbloquea el cierre.
  assert.equal((await pedir("/api/zonas/finalizar", { method: "POST", token: emp2Token, body: {} })).status, 200);
  assert.equal((await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  })).status, 200);
});

test("lecturas offline de inventario cerrado se rechazan sin reasignarse; captura válida conserva origen", async () => {
  const { inv: cerrado, zona: zonaCerrada } = await nuevoEscenario("offline-cerrado");
  assert.equal((await pedir("/api/cierre/finalizar", {
    method: "POST", body: { inventarioId: cerrado.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
  })).status, 200);

  const { inv: activo, zona } = await nuevoEscenario("offline-activo");
  await codigo(activo, zona, "7990000001141", 2, 0, { referencia: "REF-OFF" });
  const sesion = await prisma.sesionZona.create({
    data: { usuarioId: emp2Id, zonaId: zona.id, estado: "ACTIVA" },
  });
  const captura = new Date(Date.now() - 60000).toISOString();

  const rechazada = await pedir("/api/escaneos", {
    token: emp2Token,
    body: { codigoBarras: "7990000001141", inventarioId: cerrado.id, localId: LOCAL_ID, zonaId: zona.id, sesionId: sesion.id, fechaCaptura: captura },
  });
  assert.equal(rechazada.status, 409);
  assert.equal(await prisma.escaneo.count({ where: { codigoLeido: "7990000001141" } }), 0, "no se reasignó al inventario activo");
  assert.equal((await pedir("/api/escaneos", {
    token: emp2Token,
    body: { codigoBarras: "7990000001141", inventarioId: activo.id, localId: 999, zonaId: zona.id },
  })).status, 403);
  assert.equal((await pedir("/api/escaneos", {
    token: emp2Token,
    body: { codigoBarras: "7990000001141", inventarioId: activo.id, localId: LOCAL_ID, zonaId: zonaCerrada.id },
  })).status, 409);
  assert.equal((await pedir("/api/escaneos", {
    token: emp2Token,
    body: { codigoBarras: "7990000001141", inventarioId: activo.id, fechaCaptura: "no-es-fecha" },
  })).status, 400);

  const aceptada = await pedir("/api/escaneos", {
    token: emp2Token,
    body: { codigoBarras: "7990000001141", inventarioId: activo.id, localId: LOCAL_ID, zonaId: zona.id, sesionId: sesion.id, fechaCaptura: captura },
  });
  assert.equal(aceptada.status, 201);
  const fila = await prisma.escaneo.findFirst({ where: { inventarioId: activo.id, codigoLeido: "7990000001141" } });
  assert.equal(Number(fila.inventarioId), activo.id);
  assert.equal(Number(fila.zonaId), zona.id);
  assert.ok(Math.abs(new Date(fila.leidoEn).getTime() - new Date(captura).getTime()) < 1000, "conserva fecha de captura");
});

test("cierre simultáneo por dos administradoras: snapshot del responsable real y escrituras concurrentes bloqueadas", async () => {
  const { inv, zona } = await nuevoEscenario("dos-admins");
  const code = "7990000001151";
  await codigo(inv, zona, code, 1, 3, { referencia: "REF-2ADM" });
  const conf = await confirmar(inv, code, 2);
  const lectura = await prisma.escaneo.findFirst({ where: { inventarioId: inv.id, codigoLeido: code } });

  const [r1, r2] = await Promise.all([
    pedir("/api/cierre/finalizar", { method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true } }),
    pedir("/api/cierre/finalizar", { method: "POST", token: admin2Token, body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true } }),
  ]);
  const ganador = r1.status === 200 ? { resp: r1, token: adminToken, id: adminId, nombre: "Admin Pruebas" }
    : { resp: r2, token: admin2Token, id: admin2Id, nombre: admin2Nombre };
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  assert.equal(await prisma.informeCierre.count({ where: { inventarioId: inv.id } }), 1);
  const snap = (await pedir(`/api/cierre/informe/${inv.id}`)).body.datos;
  assert.equal(snap.inventario.cerradoPorId, ganador.id);
  assert.equal(snap.inventario.cerradoPor.nombre, ganador.nombre);
  assert.equal(ganador.resp.body.cerradoPor, ganador.nombre);
  const antes = JSON.stringify(snap);

  const intentos = await Promise.allSettled([
    pedir(`/api/escaneos/${lectura.id}?tipo=escaneo`, { method: "DELETE" }),
    pedir("/api/escaneos/identificar", { method: "POST", body: { inventarioId: inv.id, codigoBarras: code, referencia: "CAMBIO" } }),
    pedir("/api/escaneos/sobrantes", { method: "POST", body: { inventarioId: inv.id, codigoBarras: code, cantidad: 1 } }),
    pedir(`/api/escaneos/sobrantes/${conf.id}`, { method: "DELETE" }),
    pedir(`/api/inventarios/${inv.id}/reiniciar-escaneos`, { method: "POST" }),
    pedir(`/api/inventarios/${inv.id}/activar`, { method: "PATCH" }),
    pedir(`/api/inventarios/${inv.id}?confirmar=SI`, { method: "DELETE" }),
  ]);
  for (const r of intentos) {
    assert.equal(r.status, "fulfilled", "ninguna escritura concurrente produjo error 500");
    assert.equal(r.value.status, 409, `escritura posterior al cierre rechazada: ${r.value.status}`);
  }
  assert.equal(JSON.stringify((await pedir(`/api/cierre/informe/${inv.id}`)).body.datos), antes);
});

test("escaneos simultáneos de varios empleados y cambio concurrente de zona sin perder lecturas", async () => {
  const { inv, zona } = await nuevoEscenario("multi-empleado");
  const code = "7990000001161";
  await codigo(inv, zona, code, 20, 0, { referencia: "REF-MULTI" });
  const compartida = await prisma.zona.create({
    data: { localId: LOCAL_ID, inventarioId: null, numero: 998, nombre: "Compartida multi" },
  });
  const [s1, s2] = await Promise.all([
    pedir("/api/zonas/seleccionar", { token: empToken, body: { zonaId: zona.id } }),
    pedir("/api/zonas/seleccionar", { token: emp2Token, body: { zonaId: compartida.id } }),
  ]);
  assert.equal(s1.status, 201);
  assert.equal(s2.status, 201);

  const escaneos = await Promise.all(Array.from({ length: 10 }, (_, i) =>
    pedir("/api/escaneos", { token: i % 2 ? emp2Token : empToken, body: { codigoBarras: code } }),
  ));
  assert.ok(escaneos.every((r) => r.status === 201));
  assert.equal(await prisma.escaneo.count({ where: { inventarioId: inv.id } }), 10);

  // Cambio de zona concurrente con lecturas del mismo empleado.
  const [cambio, ...mas] = await Promise.all([
    pedir("/api/zonas/seleccionar", { token: empToken, body: { zonaId: compartida.id } }),
    ...Array.from({ length: 6 }, () => pedir("/api/escaneos", { token: empToken, body: { codigoBarras: code } })),
  ]);
  assert.equal(cambio.status, 201);
  assert.ok(mas.every((r) => r.status === 201));
  assert.equal(await prisma.escaneo.count({ where: { inventarioId: inv.id } }), 16);
});

test("cierre y activación/maestra concurrentes se serializan sin deadlocks; historial permanece inmutable", async () => {
  const { inv: otra } = await nuevoEscenario("serializacion-b");
  await activarInventarioDirecto(otra.id);
  const { inv, zona } = await nuevoEscenario("serializacion-a");
  await codigo(inv, zona, "7990000001171", 1, 1, { referencia: "REF-SER" });

  const resultados = await Promise.allSettled([
    pedir("/api/cierre/finalizar", {
      method: "POST", body: { inventarioId: inv.id, localId: LOCAL_ID, confirmarNovedadesPendientes: true },
    }),
    pedir(`/api/inventarios/${otra.id}/activar`, { method: "PATCH" }),
    pedir(`/api/inventarios/${inv.id}/reiniciar-escaneos`, { method: "POST" }),
  ]);
  assert.ok(resultados.every((r) => r.status === "fulfilled"), "sin deadlocks ni 500");
  assert.ok(resultados.every((r) => [200, 409].includes(r.value.status)),
    `estados inesperados: ${resultados.map((r) => r.value?.status ?? r.reason?.message).join(', ')}`);

  const informe = await pedir(`/api/cierre/informe/${inv.id}`);
  if (informe.status === 200) {
    const snap = JSON.stringify(informe.body.datos);
    const { inv: posterior, zona: zonaPost } = await nuevoEscenario("post-serializacion");
    await codigo(posterior, zonaPost, "7990000001172", 5, 1, { referencia: "REF-POST" });
    assert.equal((await pedir(`/api/inventarios/${posterior.id}/activar`, { method: "PATCH" })).status, 200);
    assert.equal(JSON.stringify((await pedir(`/api/cierre/informe/${inv.id}`)).body.datos), snap);
  }
});

async function activarInventarioDirecto(id) {
  const r = await pedir(`/api/inventarios/${id}/activar`, { method: "PATCH" });
  assert.equal(r.status, 200);
}
