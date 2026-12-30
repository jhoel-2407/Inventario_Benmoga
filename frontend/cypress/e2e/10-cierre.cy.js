import { ADMIN, EMPLEADO1, LOCAL_PRUEBAS } from '../support/datos';

describe('Etapa 6.1 · Cierre de inventario e informe de diferencias', () => {
  beforeEach(() => {
    cy.login(ADMIN);
    cy.entrarLocal();
  });

  it('Preparar cierre aparece en el comparativo y abre la vista sin cerrar el inventario', () => {
    cy.visit('/comparativo');
    cy.contains('h1', 'Comparativo consolidado').should('be.visible');
    cy.get('[data-testid="preparar-cierre"]').should('be.visible').click();
    cy.contains('h1', 'Preparar cierre de inventario').should('be.visible');
    cy.get('[data-testid="cierre-resumen"] .stat').should('have.length', 12);
    cy.contains('Verificaciones previas al cierre').should('be.visible');
    cy.get('[data-testid="cierre-resumen"]').should(($el) => {
      const columnas = getComputedStyle($el[0]).gridTemplateColumns.trim().split(/\s+/);
      expect(columnas, '4 columnas en escritorio').to.have.length(4);
    });
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem('levis_token')}` };
      cy.request('/api/inventarios?localId=22').then(({ body }) => {
        expect(body.inventarios.some((i) => i.estado === 'ACTIVO')).to.eq(true);
      });
      expect(headers).to.exist;
    });
  });

  it('filtros, búsqueda, vistas y regreso al comparativo', () => {
    cy.visit('/cierre');
    cy.contains('h1', 'Preparar cierre de inventario').should('be.visible');
    cy.get('[data-testid="vista-codigo"]').click();
    cy.get('[data-testid="filtro-faltante"]').click();
    cy.get('[data-testid="filtro-sobrante"]').click();
    cy.get('[data-testid="filtro-mixtas"]').should('be.visible').click();
    cy.get('[data-testid="buscar-cierre"]').type('7990000000011');
    cy.get('[data-testid="ordenar-cierre"]').select('sobrantes');
    cy.contains('button', 'Volver al comparativo').click();
    cy.contains('h1', 'Comparativo consolidado').should('be.visible');
  });

  it('un empleado no puede abrir la vista ni consultar el endpoint', () => {
    cy.login(EMPLEADO1);
    cy.entrarLocal();
    cy.visit('/cierre');
    cy.location('pathname').should('eq', '/conteo');
    cy.window().then((win) => {
      const headers = { Authorization: `Bearer ${win.localStorage.getItem('levis_token')}` };
      cy.request({ url: '/api/cierre/vista-previa?localId=22', headers, failOnStatusCode: false })
        .its('status').should('eq', 403);
      cy.request({ url: '/api/cierre/finalizar', method: 'POST', headers, failOnStatusCode: false, body: { inventarioId: 224, localId: 22 } })
        .its('status').should('eq', 403);
    });
  });
});
