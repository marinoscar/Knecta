// Who and what the company is. Everything here is invented; only the names of
// cities and countries are real. People have Hispanic names.

export const REGIONS = [
  // name, country, sales tax rate, warehouse
  { id: 1, name: 'US South', country: 'United States', tax: 0.0825, warehouse: 1 },
  { id: 2, name: 'US Southeast', country: 'United States', tax: 0.07, warehouse: 1 },
  { id: 3, name: 'US West', country: 'United States', tax: 0.0875, warehouse: 1 },
  { id: 4, name: 'Mexico North', country: 'Mexico', tax: 0.16, warehouse: 2 },
  { id: 5, name: 'Mexico Central', country: 'Mexico', tax: 0.16, warehouse: 2 },
  { id: 6, name: 'Central America', country: 'Costa Rica', tax: 0.13, warehouse: 2 },
];

export const WAREHOUSES = [
  { id: 1, name: 'Dallas Distribution Center', city: 'Dallas', region: 1, opened: '2016-03-01' },
  { id: 2, name: 'Monterrey Distribution Center', city: 'Monterrey', region: 4, opened: '2018-06-15' },
];

// city, region, format, square metres, opened, closed, relative size
export const STORES = [
  ['Houston', 1, 'flagship', 3200, '2015-04-10', null, 1.7],
  ['Dallas', 1, 'flagship', 2900, '2015-09-01', null, 1.5],
  ['San Antonio', 1, 'standard', 1800, '2016-05-20', null, 1.1],
  ['Austin', 1, 'standard', 1700, '2017-03-11', null, 1.2],
  ['El Paso', 1, 'compact', 900, '2018-10-05', null, 0.7],
  ['Miami', 2, 'flagship', 2800, '2016-11-18', null, 1.5],
  ['Orlando', 2, 'standard', 1600, '2018-02-09', null, 1.0],
  ['Tampa', 2, 'standard', 1500, '2019-07-12', null, 0.9],
  ['Atlanta', 2, 'standard', 1700, '2019-10-25', null, 1.0],
  ['Los Angeles', 3, 'flagship', 3000, '2017-08-19', null, 1.6],
  ['San Diego', 3, 'standard', 1600, '2018-04-28', null, 1.0],
  ['Phoenix', 3, 'standard', 1500, '2019-03-15', null, 0.9],
  ['Fresno', 3, 'compact', 850, '2020-09-04', '2025-06-30', 0.5],
  ['Monterrey', 4, 'flagship', 2700, '2018-07-07', null, 1.3],
  ['Chihuahua', 4, 'standard', 1400, '2019-11-22', null, 0.8],
  ['Tijuana', 4, 'compact', 950, '2021-05-14', null, 0.7],
  ['Mexico City', 5, 'flagship', 3100, '2018-11-30', null, 1.6],
  ['Guadalajara', 5, 'standard', 1700, '2019-06-21', null, 1.0],
  ['Puebla', 5, 'standard', 1400, '2021-03-26', null, 0.8],
  ['San Jose', 6, 'standard', 1500, '2021-10-15', null, 0.8],
  ['Las Vegas', 3, 'standard', 1600, '2023-09-15', null, 0.9],
  ['Queretaro', 5, 'standard', 1450, '2024-05-10', null, 0.8],
  ['Charlotte', 2, 'standard', 1550, '2025-03-21', null, 0.9],
  ['Panama City', 6, 'standard', 1500, '2026-04-17', null, 0.8],
].map(([city, region, format, area, opened, closed, size], i) => ({ id: i + 1, city, region, format, area, opened, closed, size }));

// department, category, price range, unit cost as a share of price, return rate,
// share of demand, demand by month (Jan to Dec), product nouns
const EVEN = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
const SUMMER = [0.5, 0.6, 1, 1.4, 1.7, 1.8, 1.6, 1.2, 0.8, 0.6, 0.4, 0.4];
const WINTER = [1.5, 1.3, 0.9, 0.7, 0.5, 0.4, 0.4, 0.6, 0.9, 1.3, 1.6, 1.9];
const GIFTS = [0.7, 0.8, 0.8, 0.9, 1, 0.9, 0.8, 0.9, 0.9, 1, 1.5, 1.8];
const SCHOOL = [1.1, 0.8, 0.8, 0.8, 0.9, 1, 1.4, 1.7, 1.1, 0.8, 0.8, 0.8];
export const CATEGORIES = [
  ['Home', 'Furniture', 90, 890, 0.56, 0.07, 6, EVEN, ['Sofa', 'Armchair', 'Dining Table', 'Bookcase', 'Nightstand', 'Desk', 'TV Stand', 'Bench']],
  ['Home', 'Bedding', 18, 190, 0.45, 0.06, 10, WINTER, ['Duvet', 'Sheet Set', 'Blanket', 'Pillow', 'Quilt', 'Mattress Topper']],
  ['Home', 'Lighting', 15, 210, 0.44, 0.05, 8, EVEN, ['Floor Lamp', 'Table Lamp', 'Pendant Light', 'Wall Light', 'LED Strip']],
  ['Home', 'Decor', 8, 130, 0.38, 0.04, 14, GIFTS, ['Vase', 'Mirror', 'Rug', 'Cushion', 'Picture Frame', 'Candle Set', 'Wall Clock']],
  ['Kitchen', 'Cookware', 14, 240, 0.48, 0.04, 12, GIFTS, ['Frying Pan', 'Stock Pot', 'Wok', 'Baking Dish', 'Knife Set', 'Dutch Oven']],
  ['Kitchen', 'Small Appliances', 25, 380, 0.62, 0.08, 11, GIFTS, ['Blender', 'Coffee Maker', 'Air Fryer', 'Toaster', 'Stand Mixer', 'Kettle']],
  ['Kitchen', 'Tableware', 9, 110, 0.4, 0.03, 9, EVEN, ['Plate Set', 'Glass Set', 'Mug Set', 'Cutlery Set', 'Serving Bowl']],
  ['Outdoor', 'Garden', 10, 260, 0.46, 0.05, 8, SUMMER, ['Planter', 'Hose Reel', 'Garden Tool Set', 'Raised Bed', 'Solar Light']],
  ['Outdoor', 'Patio', 45, 720, 0.55, 0.06, 6, SUMMER, ['Patio Set', 'Parasol', 'Hammock', 'Fire Pit', 'Grill', 'Lounger']],
  ['Family', 'Kids Room', 12, 290, 0.47, 0.05, 7, SCHOOL, ['Bunk Bed', 'Toy Chest', 'Study Desk', 'Night Light', 'Play Mat']],
  ['Family', 'Storage', 7, 160, 0.42, 0.03, 9, SCHOOL, ['Storage Box', 'Shoe Rack', 'Closet Organizer', 'Basket', 'Shelf Unit']],
].map(([department, name, low, high, cost, returns, demand, season, nouns], i) => ({ id: i + 1, department, name, low, high, cost, returns, demand, season, nouns }));

export const BRANDS = ['Alameda Basics', 'Luz Clara', 'Roble & Lino', 'Cocina Viva', 'Tierra Alta', 'Nido', 'Brisa', 'Oficio'];
export const LINES = ['Sierra', 'Olmo', 'Mar', 'Aurora', 'Prado', 'Cima', 'Laguna', 'Sol', 'Ceiba', 'Nogal', 'Vela', 'Duna', 'Jade', 'Coral', 'Trigo', 'Niebla'];
export const COLOURS = ['White', 'Black', 'Natural', 'Grey', 'Blue', 'Green', 'Terracotta', 'Beige'];

// name, country, currency, usual days from order to receipt
export const SUPPLIERS = [
  ['Muebles del Norte', 'Mexico', 'MXN', 18], ['Textiles Andinos', 'Colombia', 'COP', 32], ['Lumen Iberica', 'Spain', 'EUR', 38],
  ['Ceramica Talavera Real', 'Mexico', 'MXN', 16], ['Great Plains Housewares', 'United States', 'USD', 10], ['Electrohogar Sur', 'Mexico', 'MXN', 21],
  ['Vidrios Castellanos', 'Spain', 'EUR', 36], ['Jardines Bajio', 'Mexico', 'MXN', 14], ['Patio Craft Supply', 'United States', 'USD', 12],
  ['Maderas Quindio', 'Colombia', 'COP', 34], ['Lone Star Storage', 'United States', 'USD', 9], ['Hilos de Medellin', 'Colombia', 'COP', 30],
  ['Forja Vasca', 'Spain', 'EUR', 40], ['Sunbelt Plastics', 'United States', 'USD', 11],
].map(([name, country, currency, lead], i) => ({ id: i + 1, name, country, currency, lead }));

/** The suppliers of each category, by category id. */
export const CATEGORY_SUPPLIERS = { 1: [1, 10], 2: [2, 12], 3: [3], 4: [4, 7], 5: [5, 13], 6: [6], 7: [4, 7], 8: [8, 14], 9: [9], 10: [10, 1], 11: [11, 14] };

/** Units of the currency for one US dollar, around which the rate moves. */
export const CURRENCIES = { MXN: 18.2, COP: 4100, EUR: 0.92 };

// name, days in transit, cost of a parcel in cents
export const CARRIERS = [
  { id: 1, name: 'Rapido Parcel', days: [2, 4], cost: 620 },
  { id: 2, name: 'Union Freight Lines', days: [3, 6], cost: 480 },
  { id: 3, name: 'Correo Express', days: [1, 3], cost: 890 },
];

// name, share of attributed orders, daily spend in cents, clicks for a dollar, impressions for a click
export const PAID_CHANNELS = [
  { id: 1, name: 'Paid Search', share: 5, spend: 21000, clicks: 1.1, views: 28 },
  { id: 2, name: 'Paid Social', share: 4, spend: 18000, clicks: 1.6, views: 85 },
  { id: 3, name: 'Email', share: 4, spend: 2600, clicks: 9, views: 22 },
  { id: 4, name: 'Affiliates', share: 2, spend: 6500, clicks: 1.3, views: 40 },
  { id: 5, name: 'Display', share: 1, spend: 7000, clicks: 0.9, views: 310 },
];
export const FREE_CHANNELS = [{ id: 6, name: 'Organic Search' }, { id: 7, name: 'Direct' }];

// name, first and last month-day, discount, categories (null = all), more demand
export const PROMOTIONS = [
  ['Winter Clearance', [1, 5], [1, 20], 0.2, [2, 4], 1.15],
  ['Spring Refresh', [4, 10], [4, 20], 0.15, [8, 9], 1.15],
  ['Mid-Year Sale', [6, 15], [6, 30], 0.15, null, 1.2],
  ['Back to School', [8, 10], [8, 31], 0.1, [10, 11], 1.1],
  ['Black Week', [11, 20], [11, 30], 0.25, null, 1.7],
  ['Holiday Gifts', [12, 10], [12, 23], 0.1, [4, 5, 6], 1.25],
];

export const FIRST_NAMES = ['María', 'José', 'Lucía', 'Carlos', 'Sofía', 'Javier', 'Valentina', 'Diego', 'Camila', 'Andrés', 'Isabella', 'Miguel', 'Daniela', 'Fernando', 'Gabriela', 'Ricardo', 'Paula', 'Alejandro', 'Elena', 'Roberto', 'Mariana', 'Luis', 'Carmen', 'Mateo', 'Natalia', 'Emilio', 'Ximena', 'Raúl', 'Adriana', 'Sebastián', 'Teresa', 'Tomás', 'Beatriz', 'Hugo', 'Rosa', 'Iván', 'Clara', 'Pablo', 'Verónica', 'Joaquín'];
export const LAST_NAMES = ['López', 'García', 'Castillo', 'Rodríguez', 'Morales', 'Hernández', 'Vargas', 'Jiménez', 'Ramírez', 'Torres', 'Mendoza', 'Flores', 'Rojas', 'Navarro', 'Delgado', 'Salazar', 'Ortega', 'Fuentes', 'Aguilar', 'Campos', 'Herrera', 'Medina', 'Solano', 'Quesada', 'Paredes', 'Cordero', 'Villalobos', 'Escobar', 'Peña', 'Montoya', 'Zamora', 'Ibarra', 'Lara', 'Cabrera', 'Espinoza', 'Arias'];

export const DEPARTMENTS = ['Store Operations', 'Distribution', 'Customer Service', 'Marketing', 'Finance', 'People', 'Merchandising', 'Technology'].map((name, i) => ({ id: i + 1, name }));

// title, department, yearly salary in dollars, usual years in the job
export const JOBS = [
  ['Store Manager', 1, 68000, 5], ['Shift Supervisor', 1, 44000, 3], ['Sales Associate', 1, 32000, 1.7],
  ['Warehouse Manager', 2, 74000, 6], ['Warehouse Associate', 2, 36000, 2],
  ['Service Manager', 3, 70000, 5], ['Service Agent', 3, 37000, 1.9],
  ['Marketing Manager', 4, 86000, 4], ['Marketing Specialist', 4, 58000, 2.6],
  ['Finance Director', 5, 142000, 6], ['Accountant', 5, 63000, 3.5],
  ['People Manager', 6, 82000, 5], ['Recruiter', 6, 55000, 2.6],
  ['Merchandising Director', 7, 128000, 6], ['Buyer', 7, 66000, 3.2],
  ['Technology Director', 8, 148000, 5], ['Software Engineer', 8, 104000, 2.8], ['Data Analyst', 8, 82000, 2.6],
].map(([title, department, salary, years], i) => ({ id: i + 1, title, department, salary, years }));

/** Jobs outside the stores: [job id, how many]. The first one of a department leads it. */
export const OFFICE_JOBS = [[4, 2], [5, 12], [6, 1], [7, 7], [8, 1], [9, 3], [10, 1], [11, 3], [12, 1], [13, 1], [14, 1], [15, 3], [16, 1], [17, 3], [18, 2]];

export const ACCOUNTS = [
  [1000, 'Cash', 'asset'], [1200, 'Inventory', 'asset'], [2000, 'Accounts Payable', 'liability'], [2200, 'Sales Tax Payable', 'liability'], [3000, 'Owner Equity', 'equity'],
  [4000, 'Product Revenue', 'revenue'], [4100, 'Shipping Revenue', 'revenue'], [4900, 'Sales Returns', 'contra_revenue'],
  [5000, 'Cost of Goods Sold', 'expense'], [6000, 'Salaries', 'expense'], [6100, 'Store Rent', 'expense'], [6200, 'Marketing', 'expense'], [6300, 'Outbound Freight', 'expense'],
].map(([number, name, type]) => ({ number, name, type }));
