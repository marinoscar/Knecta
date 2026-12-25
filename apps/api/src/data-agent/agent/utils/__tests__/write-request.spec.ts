import { isWriteRequest } from '../write-request';

/** #856: the safety net on a question the router called conversational. */
describe('isWriteRequest (DA6.12)', () => {
  it.each([
    'Delete the downtime events for 2025',
    'delete the report rows of last week',
    'Please drop the staging table',
    'TRUNCATE orders',
    'Insert a new customer named Acme',
    'insert into orders values (1, 2)',
    'Update the status of order 42 to shipped',
    'Update orders set status = 1',
    'Remove the duplicated suppliers',
    'Create a table called downtime_2026',
    'create table t (id int)',
    'Create a new supplier for the north region',
    'Alter the orders table to add a column',
    'Load the March file into the warehouse',
    '  "Delete the events"',
    'Borra los eventos de 2025',
    'Por favor, elimina los pedidos cancelados',
    '¡Elimina las órdenes de marzo!',
    'Inserta un cliente nuevo',
    'Actualiza el precio del producto 7',
    'Crea una tabla llamada ventas',
  ])('catches "%s"', (question) => {
    expect(isWriteRequest(question)).toBe(true);
  });

  it.each([
    'Create a chart of sales by region',
    'create me a bar chart showing net revenue',
    'Create a line graph for 2025',
    'Create a table of sales by region',
    'Create a summary table with the top suppliers',
    'Create a report on downtime',
    'Create a forecast for next year',
    'Create a list of suppliers',
    'Create a SQL query that counts orders',
    'Update me on the downtime this month',
    'Update us about sales',
    'Update on the north plant?',
    'Update your previous answer',
    'Update the chart to use months',
    'Remove the outliers',
    'Remove the cancelled orders from the chart',
    'Insert the totals in the summary',
    'Drop in sales last month?',
    'Load factor by plant',
    'Load more results',
    'Delete this conversation',
    'Crea un gráfico de ventas por región',
    'Crea una gráfica mensual de ventas',
    'Crea un informe de paradas',
    'Crea una tabla con las ventas por región',
    'Actualiza el gráfico',
    'Elimina los cancelados del gráfico',
    'How do I delete a chart?',
    'Which orders did we delete in 2025?',
    'What does "created" mean?',
    'Creation dates of the orders',
    'Hello',
    'Delete',
    '',
  ])('leaves "%s" to the router', (question) => {
    expect(isWriteRequest(question)).toBe(false);
  });
});
