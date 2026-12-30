import "dotenv/config";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { app } from "../src/app.js";

const prisma = new PrismaClient();
const LOCAL_ID = 22;
const PREFIJO = "TEST-ANALITICA-5.1-";
const createdInventoryIds = new Set();
const createdProductCodes = new Set();
let servidor = null;
let baseUrl = "";
let token = "";

async function pedir(path, opciones = {}) {
  const resp = await fetch(`${baseUrl}${path}`, {
    ...opciones,
    headers: {
      ...(opciones.body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opciones.headers || {}),
    },
  });
  const texto = await resp.text();
  let cuerpo = null;
  try { cuerpo = JSON.parse(texto); } catch { cuerpo = texto; }
  return { status: resp.status, body: cuerpo };
}

async function limpiarInventarios() {
  for (const id of createdInventoryIds) {
    await prisma.escaneo.deleteMany({ where: { inventarioId: id } });
    await prisma.escaneoNovedad.deleteMany({ where: { inventarioId: id } });
    await prisma.inventarioProducto.deleteMany({ where: { inventarioId: id } });
    await prisma.zona.deleteMany({ where: { inventarioId: id } });
    await prisma.clasificacionCodigo.deleteMany({ where: { inventarioId: id } });
    await prisma.identificacionCodigo.deleteMany({ where: { inventarioId: id } });
    await prisma.inventario.deleteMany({ where: { id } });
  }
  createdInventoryIds.clear();
  if (createdProductCodes.size) {
    await prisma.producto.deleteMany({ where: { codigoBarras: { in: [...createdProductCodes] } } });
    createdProductCodes.clear();
  }
}

async function crearInventario(nombre, fecha = Date.now()) {
  const usuario = await prisma.usuario.findUnique({ where: { correo: "operario1@benmoga.test" } });
  const inv = await prisma.inventario.create({
    data: {
      localId: LOCAL_ID,
      nombre: `${PREFIJO}${nombre}`,
      estado: "ACTIVO",
      creadoPorId: usuario.id,
      fechaInventario: new Date(fecha),
    },
  });
  createdInventoryIds.add(inv.id);
  const zona = await prisma.zona.create({ data: { inventarioId: inv.id, localId: LOCAL_ID, numero: 999 } });
  return { inv, zona, usuario };
}

async function crearCodigo(inv, zona, usuario, codigo, existencia, conteos) {
  createdProductCodes.add(codigo);
  const producto = await prisma.producto.upsert({
    where: { codigoBarras: codigo },
    update: { descripcion: codigo },
    create: { codigoBarras: codigo, descripcion: codigo },
  });
  const ip = await prisma.inventarioProducto.create({
    data: { inventarioId: inv.id, productoId: producto.id, existenciaInicial: existencia },
  });
  for (let i = 0; i < conteos; i++) {
    await prisma.escaneo.create({
      data: { inventarioId: inv.id, inventarioProductoId: ip.id, usuarioId: usuario.id, zonaId: zona.id, codigoLeido: codigo, cantidad: 1 },
    });
  }
  return ip;
}

async function analiticaDe(localId = LOCAL_ID) {
  const r = await pedir(`/api/analitica/inventario-actual?localId=${localId}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

before(async () => {
  await limpiarInventarios();
  servidor = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${servidor.address().port}`;
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ correo: "admin.pruebas@benmoga.test", password: "Pruebas123*" }),
  });
  assert.equal(login.status, 200);
  token = (await login.json()).token;
});

after(async () => {
  await limpiarInventarios();
  if (servidor) await new Promise((resolve) => servidor.close(resolve));
  await prisma.$disconnect();
});

test("tienda inexistente devuelve 404; tienda sin inventario activo devuelve 200 vacío", async () => {
  const inexistente = await pedir("/api/analitica/inventario-actual?localId=99999999");
  assert.equal(inexistente.status, 404);
  assert.equal(inexistente.body.error, "Local no encontrado.");

  const sinInventario = await analiticaDe(13);
  assert.equal(sinInventario.inventario, null);
  assert.equal(sinInventario.local.id, 13);
  assert.equal(sinInventario.indicadores.exactitud, null);

  const invalido = await pedir("/api/analitica/inventario-actual?localId=abc");
  assert.equal(invalido.status, 400);
});

test("empleado no puede consultar el endpoint", async () => {
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ correo: "operario1@benmoga.test", password: "Pruebas123*" }),
  });
  const empToken = (await login.json()).token;
  const resp = await fetch(`${baseUrl}/api/analitica/inventario-actual?localId=${LOCAL_ID}`, {
    headers: { Authorization: `Bearer ${empToken}` },
  });
  assert.equal(resp.status, 403);
});

test("exactitud 100% e inventario con cero unidades sin división por cero", async () => {
  const { inv, zona, usuario } = await crearInventario("exacto", Date.now() + 100000);
  await crearCodigo(inv, zona, usuario, "7990000000911", 2, 2);
  const exacto = await analiticaDe();
  assert.equal(exacto.inventario.id, inv.id);
  assert.equal(exacto.indicadores.exactitud, 100);
  assert.equal(exacto.indicadores.diferenciaNeta, 0);
  assert.equal(exacto.indicadores.faltantes, 0);
  assert.equal(exacto.indicadores.sobrantes, 0);

  const { inv: inv0 } = await crearInventario("cero", Date.now() + 110000);
  const cero = await analiticaDe();
  assert.equal(cero.inventario.id, inv0.id);
  assert.equal(cero.indicadores.exactitud, null);
  assert.equal(cero.indicadores.unidadesMaestra, 0);
});

test("porcentajes de las distribuciones suman el total de unidades y códigos", async () => {
  const { inv, zona, usuario } = await crearInventario("distribucion", Date.now() + 120000);
  // A(2,5), B(3,0), C(0,2), N/A identificado(2), N/A sin identificar(1)
  await crearCodigo(inv, zona, usuario, "7990000000921", 2, 5);
  await crearCodigo(inv, zona, usuario, "7990000000922", 3, 0);
  await crearCodigo(inv, zona, usuario, "7990000000923", 0, 2);
  await prisma.identificacionCodigo.create({
    data: { inventarioId: inv.id, codigoBarras: "7990000000924", descripcion: "NA id", modalidad: "manual", identificadoPor: usuario.id },
  });
  for (let i = 0; i < 2; i++) {
    await prisma.escaneoNovedad.create({
      data: { inventarioId: inv.id, usuarioId: usuario.id, zonaId: zona.id, codigoLeido: "7990000000924", posicion: i + 1 },
    });
  }
  await prisma.escaneoNovedad.create({
    data: { inventarioId: inv.id, usuarioId: usuario.id, zonaId: zona.id, codigoLeido: "7990000000925", posicion: 1 },
  });

  const d = await analiticaDe();
  assert.equal(d.indicadores.unidadesMaestra, 5);
  assert.equal(d.indicadores.unidadesEscaneadas, 10);
  assert.equal(d.indicadores.faltantes, 3);
  assert.equal(d.indicadores.sobrantes, 8);
  assert.equal(d.indicadores.diferenciaNeta, 5);
  // Σ min = 2, Σ max = 13 (incluye los 3 sobrantes N/A) → 15,38 %
  assert.equal(d.indicadores.exactitud, 15.38);
  assert.equal(d.na.codigosDistintos, 2);
  assert.equal(d.na.unidades, 3);
  assert.equal(d.na.identificados, 1);
  assert.equal(d.na.sinIdentificar, 1);
  const totalDiferencias = d.indicadores.faltantes + d.sobrantes.confirmados + d.sobrantes.pendientes;
  const totalEstados = Object.values(d.estados).reduce((a, b) => a + b, 0);
  assert.equal(totalDiferencias, 11);
  assert.equal(totalEstados, 5);
});

test("confirmaciones sin lecturas generan advertencia y no se eliminan", async () => {
  const { inv, zona, usuario } = await crearInventario("sin-lecturas", Date.now() + 130000);
  await crearCodigo(inv, zona, usuario, "7990000000931", 2, 4);
  const confirmada = await prisma.clasificacionCodigo.create({
    data: { inventarioId: inv.id, codigoBarras: "7990000000931", clasificacion: "SOBRANTE_PROPIO", cantidad: 2, usuarioId: usuario.id },
  });

  const antes = await analiticaDe();
  assert.equal(antes.sobrantes.advertencias.length, 0);
  assert.equal(antes.sobrantes.confirmados, 2);
  assert.equal(antes.sobrantes.pendientes, 0);

  // Se eliminan todas las lecturas del código confirmado.
  await prisma.escaneo.deleteMany({ where: { inventarioId: inv.id, codigoLeido: "7990000000931" } });
  const despues = await analiticaDe();
  const aviso = despues.sobrantes.advertencias.find((a) => a.tipo === "sin_lecturas");
  assert.ok(aviso, "debe advertir sobre confirmación sin lecturas");
  assert.equal(aviso.codigoBarras, "7990000000931");
  assert.equal(aviso.confirmado, 2);
  assert.ok(despues.sobrantes.pendientes >= 0, "sin pendientes negativos");
  assert.ok(await prisma.clasificacionCodigo.findUnique({ where: { id: confirmada.id } }), "registro conservado");
});

test("exceso de confirmación sobre sobrantes disponibles genera advertencia", async () => {
  const { inv, zona, usuario } = await crearInventario("exceso", Date.now() + 140000);
  await crearCodigo(inv, zona, usuario, "7990000000941", 2, 5);
  await prisma.clasificacionCodigo.create({
    data: { inventarioId: inv.id, codigoBarras: "7990000000941", clasificacion: "SOBRANTE_PROPIO", cantidad: 3, usuarioId: usuario.id },
  });
  const lecturas = await prisma.escaneo.findMany({
    where: { inventarioId: inv.id, codigoLeido: "7990000000941" },
    select: { id: true },
    take: 4,
  });
  await prisma.escaneo.deleteMany({ where: { id: { in: lecturas.map((l) => l.id) } } });
  const d = await analiticaDe();
  const aviso = d.sobrantes.advertencias.find((a) => a.tipo === "exceso_confirmado");
  assert.ok(aviso);
  assert.equal(aviso.confirmado, 3);
  assert.equal(aviso.disponibles, 0);
  assert.equal(d.sobrantes.pendientes, 0);
});
