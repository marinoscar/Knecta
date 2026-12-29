// Who and what the company is: Casa Alameda Coffee Company, a US chain of Costa
// Rican coffee shops with an online shop. Everything here is invented; only the
// names of places are real. Everything is in English; people have Hispanic names.

export const COMPANY = 'Casa Alameda';

/** The two roasteries. Each one also is the warehouse of its regions. */
export const ROASTERIES = [
  { id: 1, name: 'Houston Roastery', city: 'Houston', state: 'TX', port: 'Port of Houston', opened: '2015-09-01', days: 21 },
  { id: 2, name: 'Newark Roastery', city: 'Newark', state: 'NJ', port: 'Port of Newark', opened: '2019-03-01', days: 26 },
];

// share: of the online orders, in percent
export const REGIONS = [
  { id: 1, name: 'Texas', tax: 0.0825, roastery: 1, share: 22, states: ['TX'] },
  { id: 2, name: 'Southeast', tax: 0.07, roastery: 2, share: 22, states: ['FL', 'GA', 'NC', 'TN'] },
  { id: 3, name: 'Northeast', tax: 0.0725, roastery: 2, share: 24, states: ['NY', 'NJ', 'MA', 'DC', 'PA'] },
  { id: 4, name: 'Midwest', tax: 0.0775, roastery: 2, share: 12, states: ['IL', 'MN', 'OH', 'MI'] },
  { id: 5, name: 'West', tax: 0.085, roastery: 1, share: 20, states: ['CA', 'WA', 'OR', 'CO', 'AZ'] },
];

// name, city, state, region, time zone, format, seats, opened, closed, relative size
export const SHOPS = [
  ['Austin South Congress', 'Austin', 'TX', 1, 'America/Chicago', 'flagship', 85, '2015-10-15', null, 1.6],
  ['Houston Heights', 'Houston', 'TX', 1, 'America/Chicago', 'standard', 50, '2016-06-04', null, 1.1],
  ['Dallas Bishop Arts', 'Dallas', 'TX', 1, 'America/Chicago', 'standard', 46, '2017-04-22', null, 1.0],
  ['San Antonio Pearl', 'San Antonio', 'TX', 1, 'America/Chicago', 'standard', 44, '2018-03-10', null, 0.9],
  ['Miami Wynwood', 'Miami', 'FL', 2, 'America/New_York', 'flagship', 80, '2017-11-03', null, 1.5],
  ['Orlando Lake Eola', 'Orlando', 'FL', 2, 'America/New_York', 'standard', 42, '2019-02-16', null, 0.9],
  ['Atlanta Midtown', 'Atlanta', 'GA', 2, 'America/New_York', 'standard', 48, '2019-08-24', null, 1.0],
  ['Charlotte South End', 'Charlotte', 'NC', 2, 'America/New_York', 'standard', 40, '2021-05-08', null, 0.8],
  ['Nashville Gulch', 'Nashville', 'TN', 2, 'America/Chicago', 'standard', 42, '2022-04-09', null, 0.9],
  ['New York Chelsea', 'New York', 'NY', 3, 'America/New_York', 'flagship', 70, '2019-05-11', null, 1.7],
  ['Brooklyn Williamsburg', 'New York', 'NY', 3, 'America/New_York', 'standard', 38, '2020-09-12', null, 1.2],
  ['Boston Back Bay', 'Boston', 'MA', 3, 'America/New_York', 'standard', 44, '2021-09-18', null, 1.0],
  ['Washington Union Market', 'Washington', 'DC', 3, 'America/New_York', 'kiosk', 12, '2022-10-01', null, 0.7],
  ['Chicago West Loop', 'Chicago', 'IL', 4, 'America/Chicago', 'standard', 52, '2020-02-08', null, 1.1],
  ['Los Angeles Silver Lake', 'Los Angeles', 'CA', 5, 'America/Los_Angeles', 'flagship', 75, '2018-09-29', null, 1.5],
  ['San Diego North Park', 'San Diego', 'CA', 5, 'America/Los_Angeles', 'standard', 40, '2021-03-20', null, 0.9],
  ['Phoenix Roosevelt Row', 'Phoenix', 'AZ', 5, 'America/Phoenix', 'standard', 38, '2022-02-12', null, 0.8],
  ['Portland Pearl District', 'Portland', 'OR', 5, 'America/Los_Angeles', 'kiosk', 14, '2021-10-02', '2025-06-30', 0.5],
  ['Minneapolis North Loop', 'Minneapolis', 'MN', 4, 'America/Chicago', 'standard', 40, '2024-09-14', null, 0.8],
  ['Denver RiNo', 'Denver', 'CO', 5, 'America/Denver', 'standard', 44, '2025-04-12', null, 0.9],
  ['Seattle Capitol Hill', 'Seattle', 'WA', 5, 'America/Los_Angeles', 'standard', 42, '2026-05-09', null, 0.9],
].map(([name, city, state, region, zone, format, seats, opened, closed, size], i) => ({ id: i + 1, name, city, state, region, zone, format, seats, opened, closed, size }));

// ─── Coffee: from the farm to the bag ───

// name, usual price in US dollars for a kilogram of green coffee
export const ORIGINS = [
  { id: 1, name: 'Tarrazu', price: 8.4 }, { id: 2, name: 'West Valley', price: 7.8 }, { id: 3, name: 'Central Valley', price: 6.6 },
  { id: 4, name: 'Tres Rios', price: 8.0 }, { id: 5, name: 'Brunca', price: 6.0 },
];
// name, origin, altitude in metres, hectares, process, partner since
export const FARMS = [
  ['Cloud Forest Farm', 1, 1850, 14, 'washed', 2015], ['La Cruz Family Farm', 1, 1700, 9, 'honey', 2016], ['Saint Mark Micromill', 1, 1900, 6, 'washed', 2019],
  ['Hummingbird Hill', 2, 1600, 11, 'honey', 2016], ['Naranjo Ridge Estate', 2, 1500, 22, 'washed', 2017], ['Red Honey Micromill', 2, 1650, 5, 'natural', 2021],
  ['Volcano View Estate', 3, 1350, 48, 'washed', 2015], ['Poas Slope Cooperative', 3, 1300, 60, 'washed', 2015], ['Heredia Heritage Farm', 3, 1450, 18, 'honey', 2018],
  ['Three Rivers Estate', 4, 1500, 26, 'washed', 2016], ['Irazu Foothills Farm', 4, 1550, 13, 'washed', 2020],
  ['Quetzal Valley Cooperative', 5, 1200, 70, 'washed', 2017], ['Southern Star Farm', 5, 1150, 34, 'natural', 2019],
].map(([name, origin, altitude, hectares, process, since], i) => ({ id: i + 1, name, origin, altitude, hectares, process, since }));

/** Share of the green weight that is left after roasting. */
export const ROAST_YIELD = 0.845;

// ─── Items: what is bought, roasted and kept in stock ───
// Quantities are whole grams, millilitres or pieces. A cost is in ten-thousandths
// of a dollar for one of them, so every sum is a whole number.

// name, country, currency, usual days from order to receipt
export const SUPPLIERS = [
  ['Hill Country Dairy', 'United States', 'USD', 2], ['Prairie Oat Company', 'United States', 'USD', 5], ['Cedar Paper Goods', 'United States', 'USD', 9],
  ['Golden Crust Bakery', 'United States', 'USD', 2], ['Sweet Valley Pantry', 'United States', 'USD', 7], ['Sarchi Artisans', 'Costa Rica', 'CRC', 30],
  ['Pacific Cacao Growers', 'Costa Rica', 'CRC', 24], ['Lombardy Brew Equipment', 'Italy', 'EUR', 34], ['Summit Outfitters', 'United States', 'USD', 14],
].map(([name, country, currency, lead], i) => ({ id: i + 1, name, country, currency, lead }));
/** Units of the currency for one US dollar, around which the rate moves. */
export const CURRENCIES = { CRC: 508, EUR: 0.92 };

const items = [];
const item = (key, name, type, unit, cost, extra) => items.push({ id: items.length + 1, key, name, type, unit, cost, ...extra });
for (const o of ORIGINS) item(`green${o.id}`, `${o.name} Green Coffee`, 'green_coffee', 'g', Math.round(o.price * 10), { origin: o.id });
// Roasted coffee: key, name, origin, roast level, demand as a bag, price of a 340 g bag in cents
export const COFFEES = [
  ['espresso', 'Casa Espresso', 3, 'medium_dark', 15, 1650], ['house', 'Morning House', 3, 'medium', 17, 1550], ['coldbrew', 'Cold Brew Roast', 5, 'medium_dark', 9, 1500],
  ['tarrazu', 'Tarrazu Reserve', 1, 'light', 14, 2150], ['honey', 'West Valley Honey', 2, 'light', 11, 2050], ['rios', 'Three Rivers Classic', 4, 'medium', 10, 1950],
  ['volcano', 'Volcano Dark', 3, 'dark', 9, 1600], ['decaf', 'Quiet Night Decaf', 5, 'medium', 6, 1700],
].map(([key, name, origin, level, demand, price]) => ({ key, name, origin, level, demand, price }));
for (const c of COFFEES) {
  const green = ORIGINS[c.origin - 1].price * 10;
  item(c.key, `${c.name} Roasted Coffee`, 'roasted_coffee', 'g', Math.round(green / ROAST_YIELD) + (c.key === 'decaf' ? 24 : 12), { origin: c.origin, level: c.level });
}
const FRESH = { fresh: true };
item('milk', 'Whole Milk', 'dairy', 'ml', 11, { supplier: 1, ...FRESH });
item('oat', 'Oat Milk', 'dairy_alternative', 'ml', 21, { supplier: 2 });
item('cup', 'Cup and Lid', 'packaging', 'each', 1500, { supplier: 3 });
item('bag', 'Coffee Bag', 'packaging', 'each', 4200, { supplier: 3 });
item('syrup', 'Vanilla Syrup', 'pantry', 'ml', 62, { supplier: 5 });
item('caramel', 'Milk Caramel Sauce', 'pantry', 'g', 88, { supplier: 5 });
item('spice', 'Pumpkin Spice Mix', 'pantry', 'g', 150, { supplier: 5 });
item('cacao', 'Costa Rican Cacao', 'pantry', 'g', 130, { supplier: 7 });
item('tea', 'Hibiscus Tea', 'pantry', 'g', 320, { supplier: 5 });

// ─── Products: what is sold ───
// `cafe` and `web` are shares of the demand in each channel; 0 is not sold there.

const EVEN = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
const HOT = [1.25, 1.2, 1.1, 1, 0.9, 0.8, 0.75, 0.78, 0.92, 1.08, 1.2, 1.25];
const COLD = [0.5, 0.55, 0.75, 1, 1.3, 1.6, 1.75, 1.65, 1.25, 0.9, 0.6, 0.5];
const FALL = [0, 0, 0, 0, 0, 0, 0, 0, 1.4, 1.6, 1.2, 0];
const HOLIDAY = [0.7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1.3, 1.8];
const GIFTS = [0.7, 0.8, 0.8, 0.85, 1.05, 0.95, 0.8, 0.8, 0.85, 1, 1.6, 2.1];

export const CATEGORIES = ['Hot Coffee', 'Cold Coffee', 'Tea and Chocolate', 'Bakery', 'Costa Rican Kitchen', 'Whole Bean Coffee', 'Brewing Equipment', 'Mugs and Gifts']
  .map((name, i) => ({ id: i + 1, name, group: i < 3 ? 'Beverages' : i < 5 ? 'Food' : i === 5 ? 'Coffee at Home' : 'Merchandise' }));

export const PRODUCTS = [];
const product = (name, category, cents, cafe, web, season, recipe, extra = {}) =>
  PRODUCTS.push({ id: PRODUCTS.length + 1, name, category: CATEGORIES[category - 1], cents, cafe, web, season, recipe, size: null, introduced: '2018-01-15', ...extra });

const SIZES = [['small', 1, 0, 3], ['medium', 1.3, 55, 5], ['large', 1.6, 95, 2.4]];
/** A drink in three sizes. `needs` is the recipe of the small one; pieces and coffee do not grow in the same way. */
const drink = (name, category, cents, demand, season, needs, introduced) => {
  for (const [size, factor, more, share] of SIZES) {
    const recipe = Object.entries(needs).map(([key, quantity]) => [key, ['espresso', 'house', 'coldbrew', 'tarrazu'].includes(key) ? (size === 'large' ? quantity * 1.5 : quantity) : Math.round(quantity * factor)]);
    product(`${name}, ${size}`, category, cents + more, demand * share, 0, season, [...recipe, ['cup', 1]], { size, ...(introduced && { introduced }) });
  }
};
drink('House Drip Coffee', 1, 325, 1.7, HOT, { house: 20 });
drink('Tarrazu Pour Over', 1, 495, 0.5, HOT, { tarrazu: 22 }); // brewed in a wooden chorreador
drink('Cafe con Leche', 1, 465, 1.2, HOT, { espresso: 18, milk: 180 });
drink('Latte', 1, 495, 1.8, HOT, { espresso: 18, milk: 240 });
drink('Oat Latte', 1, 565, 1.0, HOT, { espresso: 18, oat: 240 });
drink('Cappuccino', 1, 475, 1.0, HOT, { espresso: 18, milk: 160 });
drink('Americano', 1, 375, 0.8, HOT, { espresso: 18 });
drink('Milk Caramel Latte', 1, 575, 0.8, HOT, { espresso: 18, milk: 220, caramel: 25 });
drink('Pumpkin Spice Latte', 1, 595, 1.1, FALL, { espresso: 18, milk: 220, spice: 14 });
drink('Cold Brew', 2, 450, 1.3, COLD, { coldbrew: 26 });
drink('Iced Latte', 2, 525, 1.3, COLD, { espresso: 18, milk: 200 });
drink('Iced Oat Vanilla Latte', 2, 625, 0.8, COLD, { espresso: 18, oat: 200, syrup: 20 });
drink('Coconut Coast Cold Brew', 2, 575, 0.6, COLD, { coldbrew: 26, oat: 60, syrup: 15 }, '2025-05-01');
drink('Hibiscus Iced Tea', 3, 395, 0.4, COLD, { tea: 8, syrup: 10 });
drink('Costa Rican Hot Chocolate', 3, 475, 0.5, HOT, { cacao: 28, milk: 220 });
drink('Holiday Cacao Mocha', 3, 625, 0.8, HOLIDAY, { espresso: 18, cacao: 20, milk: 200 });

/** A thing that is bought and sold as it is: it is its own item. */
const bought = (key, name, category, cents, cost, supplier, cafe, web, season = EVEN, extra = {}) => {
  item(key, name, category <= 5 ? 'food' : 'merchandise', 'each', cost, { supplier, ...(category <= 5 ? FRESH : {}) });
  product(name, category, cents, cafe, web, season, [[key, 1]], extra);
};
bought('croissant', 'Butter Croissant', 4, 395, 11500, 4, 6, 0);
bought('banana', 'Banana Bread', 4, 425, 11000, 4, 5, 0);
bought('guava', 'Guava and Cheese Pastry', 4, 450, 13000, 4, 5, 0);
bought('tresleches', 'Three Milks Cake', 4, 595, 18500, 4, 3, 0);
bought('cookie', 'Coffee Chocolate Cookie', 4, 325, 8500, 4, 5, 0);
bought('muffin', 'Coconut Pineapple Muffin', 4, 425, 11500, 4, 3, 0);
bought('pinto', 'Rice and Beans Breakfast Bowl', 5, 895, 31000, 4, 3.5, 0);
bought('empanada', 'Black Bean Empanada', 5, 525, 16500, 4, 4, 0);
bought('chicken', 'Chicken Empanada', 5, 575, 19000, 4, 3.5, 0);
bought('sandwich', 'Turkey and Avocado Sandwich', 5, 995, 38000, 4, 3, 0);
bought('chips', 'Plantain Chips', 5, 350, 9500, 5, 2.5, 0);

for (const c of COFFEES) {
  product(`${c.name}, 340 g`, 6, c.price, c.demand * 0.06, c.demand, GIFTS.map((x) => (x + 2) / 3), [[c.key, 340], ['bag', 1]], { size: '340 g', coffee: c.key });
  product(`${c.name}, 1 kg`, 6, Math.round((c.price * 2.55) / 50) * 50, c.demand * 0.01, c.demand * 0.45, EVEN, [[c.key, 1000], ['bag', 1]], { size: '1 kg', coffee: c.key });
}
bought('stand', 'Wooden Pour-Over Stand', 7, 4800, 165000, 6, 0.15, 5, GIFTS);
bought('filter', 'Cloth Coffee Filters, set of 3', 7, 1200, 32000, 6, 0.2, 7);
bought('press', 'French Press', 7, 3900, 142000, 8, 0.1, 4, GIFTS);
bought('grinder', 'Hand Coffee Grinder', 7, 6900, 285000, 8, 0.05, 3, GIFTS);
bought('kettle', 'Gooseneck Kettle', 7, 8900, 410000, 8, 0.03, 2, GIFTS);
bought('scale', 'Brewing Scale', 7, 4500, 178000, 8, 0.03, 2, GIFTS, { introduced: '2024-06-03' });
bought('moka', 'Stovetop Moka Pot', 7, 4200, 158000, 8, 0.05, 3, GIFTS);
bought('oxcart', 'Painted Oxcart Mug', 8, 1900, 56000, 6, 0.5, 6, GIFTS);
bought('volcanomug', 'Volcano Glaze Mug', 8, 2200, 64000, 6, 0.4, 5, GIFTS);
bought('tumbler', 'Travel Tumbler', 8, 2800, 91000, 9, 0.4, 4, GIFTS);
bought('coldcup', 'Reusable Cold Cup', 8, 1800, 48000, 9, 0.5, 3, COLD);
bought('tote', 'Coffee Sack Tote Bag', 8, 2400, 72000, 6, 0.2, 2, GIFTS, { introduced: '2025-03-03' });
bought('bars', 'Cacao Bar', 8, 750, 24000, 7, 1.2, 5, GIFTS);
bought('giftbox', 'Costa Rica Gift Box', 8, 6500, 262000, 6, 0.1, 3, [0.3, 0.5, 0.4, 0.4, 0.9, 0.7, 0.4, 0.4, 0.7, 1, 2.4, 3.6]);

export const ITEMS = items;
const byKey = new Map(items.map((x) => [x.key, x]));
export const itemOf = (key) => byKey.get(key);
for (const p of PRODUCTS) {
  p.needs = p.recipe.map(([key, quantity]) => ({ item: itemOf(key), quantity }));
  p.cost = p.needs.reduce((sum, x) => sum + x.item.cost * x.quantity, 0);
}

// ─── Selling ───

// name, days in transit, cost of a parcel in cents
export const CARRIERS = [
  { id: 1, name: 'Rapid Parcel', days: [2, 4], cost: 560 }, { id: 2, name: 'Union Ground', days: [3, 6], cost: 430 }, { id: 3, name: 'Express Couriers', days: [1, 3], cost: 840 },
];
// name, share of attributed orders, daily spend in cents, clicks for a dollar, impressions for a click
export const PAID_CHANNELS = [
  { id: 1, name: 'Paid Search', share: 5, spend: 14000, clicks: 1.1, views: 28 }, { id: 2, name: 'Paid Social', share: 5, spend: 15000, clicks: 1.6, views: 85 },
  { id: 3, name: 'Email', share: 4, spend: 1800, clicks: 9, views: 22 }, { id: 4, name: 'Affiliates', share: 2, spend: 4500, clicks: 1.3, views: 40 },
  { id: 5, name: 'Podcasts', share: 1, spend: 5500, clicks: 0.6, views: 190 },
];
export const FREE_CHANNELS = [{ id: 6, name: 'Organic Search' }, { id: 7, name: 'Direct' }];

// name, first and last month-day, discount, categories (null = all), more demand
export const PROMOTIONS = [
  ['New Harvest Weeks', [3, 10], [3, 24], 0.15, [6], 1.12],
  ['Cold Brew Summer', [6, 10], [6, 30], 0.15, [2], 1.12],
  ['Costa Rica Independence Week', [9, 12], [9, 18], 0.2, [5, 6, 8], 1.2],
  ['Coffee Day', [9, 29], [10, 1], 0.25, [1, 2, 6], 1.35],
  ['Black Week', [11, 20], [11, 30], 0.25, [6, 7, 8], 1.4],
  ['Holiday Gifts', [12, 8], [12, 20], 0.1, [7, 8], 1.2],
];

// ─── Loyalty ───

export const PROGRAM = { name: 'Alameda Rewards', pointsPerDollar: 10, rewardPoints: 1200, rewardCents: 600 };
/** Tier for a year by what the member spent in the year before, in cents. */
export const TIERS = [['harvest', 60000], ['bloom', 20000], ['sprout', 0]];

// ─── People ───

export const FIRST_NAMES = ['María', 'José', 'Lucía', 'Carlos', 'Sofía', 'Javier', 'Valentina', 'Diego', 'Camila', 'Andrés', 'Isabella', 'Miguel', 'Daniela', 'Fernando', 'Gabriela', 'Ricardo', 'Paula', 'Alejandro', 'Elena', 'Roberto', 'Mariana', 'Luis', 'Carmen', 'Mateo', 'Natalia', 'Emilio', 'Ximena', 'Raúl', 'Adriana', 'Sebastián', 'Teresa', 'Tomás', 'Beatriz', 'Hugo', 'Rosa', 'Iván', 'Clara', 'Pablo', 'Verónica', 'Joaquín'];
export const LAST_NAMES = ['López', 'García', 'Castillo', 'Rodríguez', 'Morales', 'Hernández', 'Vargas', 'Jiménez', 'Ramírez', 'Torres', 'Mendoza', 'Flores', 'Rojas', 'Navarro', 'Delgado', 'Salazar', 'Ortega', 'Fuentes', 'Aguilar', 'Campos', 'Herrera', 'Medina', 'Solano', 'Quesada', 'Paredes', 'Cordero', 'Villalobos', 'Escobar', 'Peña', 'Montoya', 'Zamora', 'Ibarra', 'Lara', 'Cabrera', 'Espinoza', 'Arias'];

export const DEPARTMENTS = ['Coffee Shops', 'Roasting and Distribution', 'Coffee Sourcing', 'Customer Care', 'Marketing', 'Finance', 'People', 'Technology'].map((name, i) => ({ id: i + 1, name }));
// title, department, yearly salary in dollars, usual years in the job
export const JOBS = [
  ['Shop Manager', 1, 58000, 4.5], ['Shift Lead', 1, 37000, 2.6], ['Barista', 1, 25500, 1.4],
  ['Roastery Manager', 2, 78000, 6], ['Roaster', 2, 52000, 4], ['Warehouse Associate', 2, 38000, 2],
  ['Head of Coffee', 3, 118000, 7], ['Green Coffee Buyer', 3, 64000, 5], ['Quality Taster', 3, 48000, 4],
  ['Customer Care Manager', 4, 66000, 5], ['Care Agent', 4, 38000, 1.9],
  ['Marketing Director', 5, 112000, 4], ['Marketing Specialist', 5, 60000, 2.6],
  ['Finance Director', 6, 128000, 6], ['Accountant', 6, 64000, 3.5],
  ['People Manager', 7, 84000, 5], ['Technology Manager', 8, 118000, 4], ['Data Analyst', 8, 82000, 2.6],
].map(([title, department, salary, years], i) => ({ id: i + 1, title, department, salary, years }));
/** Jobs outside the shops: [job id, how many, work location]. The first one of a department leads it. */
export const OFFICE_JOBS = [
  [4, 1, 'Houston Roastery'], [5, 2, 'Houston Roastery'], [6, 2, 'Houston Roastery'], [4, 1, 'Newark Roastery'], [5, 2, 'Newark Roastery'], [6, 2, 'Newark Roastery'],
  [7, 1, 'Costa Rica Sourcing Office'], [8, 1, 'Costa Rica Sourcing Office'], [9, 2, 'Costa Rica Sourcing Office'],
  [10, 1, 'Austin Headquarters'], [11, 4, 'Austin Headquarters'], [12, 1, 'Austin Headquarters'], [13, 1, 'Austin Headquarters'], [14, 1, 'Austin Headquarters'], [15, 2, 'Austin Headquarters'],
  [16, 1, 'Austin Headquarters'], [17, 1, 'Austin Headquarters'], [18, 1, 'Austin Headquarters'],
];

export const ACCOUNTS = [
  [1000, 'Cash', 'asset'], [1200, 'Inventory', 'asset'], [2000, 'Accounts Payable', 'liability'], [2200, 'Sales Tax Payable', 'liability'], [3000, 'Owner Equity', 'equity'],
  [4000, 'Coffee Shop Revenue', 'revenue'], [4100, 'Online Revenue', 'revenue'], [4200, 'Shipping Revenue', 'revenue'], [4900, 'Refunds', 'contra_revenue'],
  [5000, 'Cost of Goods Sold', 'expense'], [5100, 'Green Coffee Price Variance', 'expense'], [5200, 'Roasting Cost Absorbed', 'contra_expense'],
  [6000, 'Salaries', 'expense'], [6100, 'Shop Rent', 'expense'], [6200, 'Marketing', 'expense'], [6300, 'Parcel Freight', 'expense'], [6400, 'Ocean Freight', 'expense'],
].map(([number, name, type]) => ({ number, name, type }));
