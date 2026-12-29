// Runs the company one day at a time, from START to the as-of moment, and hands
// each row to `emit(table, values)`. No clock, no disk, no database.
//
// Two rules keep a day the same however far the simulation runs:
//  1. Random numbers come from the key of the day, person or product, and are
//     drawn whether or not the row is written.
//  2. What has not happened at the as-of moment is not written (`happened`), or
//     is written as empty (`known`). Nothing else may look at that moment.
// All amounts are whole cents until they are written.
import * as C from './company.mjs';
import { DAY, START, day, isoDay, isoTime, monthEnd, parts, ymd } from './dates.mjs';
import { during, eventsOf } from './events.mjs';
import { cumulate, random } from './random.mjs';

const usd = (cents) => (cents / 100).toFixed(2);
const plain = (text) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const COMPANY = 'Casa Alameda';
const ONLINE = 0;

const WEEKDAY_STORE = [1.1, 0.8, 0.8, 0.85, 0.95, 1.15, 1.35];
const WEEKDAY_ONLINE = [1.15, 1.1, 1, 0.95, 0.95, 0.9, 0.95];
const REGION_ONLINE = [26, 20, 22, 12, 14, 6];
const STORE_ORDERS = 7.5; // a day, for a store of size 1
const ONLINE_ORDERS = 75;
const UNITS_PER_ORDER = 2.9;
const AVERAGE_ORDER = 27000; // cents; for the budget only
const BASE_PRODUCTS = 300;
const NEW_PRODUCTS = 24; // a year

const TOTAL_DEMAND = C.CATEGORIES.reduce((sum, c) => sum + c.demand, 0);
/** How busy a month is: the season of each category by its share of demand. */
const MONTH_DEMAND = Array.from({ length: 12 }, (_, m) => C.CATEGORIES.reduce((sum, c) => sum + c.demand * c.season[m], 0) / TOTAL_DEMAND);
const storeGrowth = (n) => 1 + (0.03 * (n - START)) / 365.25;
const onlineGrowth = (n) => 1 + (0.16 * (n - START)) / 365.25;

const isOpen = (store, n) => n >= day(store.opened) && (!store.closed || n <= day(store.closed));

function makeProducts(seed, lastYear) {
  const products = [];
  const add = (introduced, index) => {
    const id = products.length + 1;
    const r = random(`${seed}:product:${id}`);
    const category = C.CATEGORIES[index % C.CATEGORIES.length];
    const price = category.low * (category.high / category.low) ** r.next();
    const list = Math.max(4, Math.round(price)) * 100 - 1;
    const noun = r.pick(category.nouns);
    const colour = r.pick(C.COLOURS);
    const product = {
      id, category, introduced, colour,
      name: `${r.pick(C.LINES)} ${noun} ${colour}`,
      brand: r.int(1, C.BRANDS.length),
      supplier: C.SUPPLIERS[r.pick(C.CATEGORY_SUPPLIERS[category.id]) - 1],
      cost: Math.round(list * category.cost * (0.9 + r.next() * 0.2)),
      popularity: Math.exp(r.normal() * 0.8),
      discontinued: null,
      prices: [{ from: introduced, cents: list }],
    };
    if (r.chance(0.12)) product.discontinued = introduced + r.int(1500, 3600);
    // About half of the prices change on February 1
    for (let year = Math.max(2023, parts(introduced).year + 1); year <= lastYear; year += 1) {
      const p = random(`${seed}:price:${id}:${year}`);
      if (!p.chance(0.5)) continue;
      const before = product.prices.at(-1).cents;
      product.prices.push({ from: ymd(year, 2, 1), cents: Math.round((before * (1.015 + p.next() * 0.05)) / 100) * 100 - 1 });
    }
    // Two products can draw the same name; the number of the line keeps them apart
    while (products.some((other) => other.name === product.name)) product.name = `${r.pick(C.LINES)} ${noun} ${colour} ${r.int(2, 99)}`;
    products.push(product);
  };
  for (let i = 0; i < BASE_PRODUCTS; i += 1) add(random(`${seed}:introduced:${i}`).int(day('2018-01-01'), START - 1), i);
  for (let year = 2023; year <= lastYear; year += 1) {
    for (let i = 0; i < NEW_PRODUCTS; i += 1) add(ymd(year, 1 + Math.floor(i / 2), 1), i + year);
  }
  // One of the five best selling small appliances is the faulty product of a year
  const candidates = products.slice(0, BASE_PRODUCTS).filter((p) => p.category.name === 'Small Appliances').sort((a, b) => b.popularity - a.popularity).slice(0, 5);
  for (const product of candidates) {
    product.popularity = Math.max(product.popularity, 4);
    product.discontinued = null;
  }
  return { products, faultyOf: (year) => candidates[(year - 2023) % candidates.length] };
}

/** Every position with the people who held it one after the other, until `until`. */
function makeStaff(seed, until, events) {
  const slots = [];
  for (const store of C.STORES) {
    const jobs = [1, 2, ...Array(Math.round(2.5 * store.size) + 1).fill(3)];
    for (const job of jobs) slots.push({ job, store, from: day(store.opened) - 14 });
  }
  for (const [job, count] of C.OFFICE_JOBS) for (let i = 0; i < count; i += 1) slots.push({ job, store: null, from: day('2015-03-01') });

  const people = [];
  slots.forEach((slot, s) => {
    const r = random(`${seed}:slot:${s}`);
    const job = C.JOBS[slot.job - 1];
    const stay = () => 45 + Math.round(-Math.log(1 - r.next()) * job.years * 365);
    const closed = slot.store?.closed ? day(slot.store.closed) : Infinity;
    // Who was there at the start of the history was hired some time before it
    let hired = Math.max(slot.from, slot.from < START ? START - stay() : slot.from);
    while (hired <= until && hired < closed - 60) {
      let end = Math.max(hired, START) + stay();
      let reason = r.chance(0.85) ? 'resigned' : 'dismissed';
      const leaves = r.chance(0.7);
      const leavesOn = r.int(0, 20);
      let gap = r.int(5, 40);
      if (leaves && slot.job === 3) {
        for (let year = parts(Math.max(hired, START)).year; year <= parts(end).year; year += 1) {
          const { staffLeaving } = events(year);
          const exit = staffLeaving.from + leavesOn;
          if (staffLeaving.id === slot.store.id && exit > hired && exit < end) {
            end = exit;
            reason = 'resigned';
            gap = 50 + leavesOn;
            break;
          }
        }
      }
      if (end >= closed) {
        end = closed;
        reason = 'store_closed';
      }
      const first = r.pick(C.FIRST_NAMES);
      const last = r.pick(C.LAST_NAMES);
      const abroad = slot.store && slot.store.region >= 4 ? 0.5 : 1;
      people.push({ slot: s, job, store: slot.store, hired, end, reason, first, last, salary: Math.round(job.salary * abroad * (0.92 + r.next() * 0.2)) * 100 });
      hired = end + gap;
    }
  });
  people.sort((a, b) => a.hired - b.hired || a.slot - b.slot);
  people.forEach((person, i) => {
    person.id = i + 1;
    const r = random(`${seed}:pay:${person.id}`);
    person.salaries = [{ from: person.hired, cents: person.salary, reason: 'hired' }];
    for (let year = parts(person.hired).year + 1; year <= parts(until).year; year += 1) {
      const from = ymd(year, 4, 1);
      const raise = 1.02 + r.next() * 0.03;
      if (from > person.end) break;
      if (from - person.hired < 180) continue;
      person.salaries.push({ from, cents: Math.round((person.salaries.at(-1).cents * raise) / 10000) * 10000, reason: 'annual_review' });
    }
  });
  const leads = people.filter((p) => [1, 4, 6, 8, 10, 12, 14, 16].includes(p.job.id));
  for (const person of people) {
    const lead = leads.findLast((p) => p.id < person.id && p.job.department === person.job.department && p.store === person.store && p.hired <= person.hired);
    person.manager = leads.includes(person) ? null : (lead?.id ?? null);
  }
  return people;
}

export function simulate({ seed = 'alameda', scale = 1, asOf, emit }) {
  const lastDay = Math.floor(asOf / DAY);
  const lastYear = parts(lastDay).year;
  const happened = (seconds) => seconds <= asOf;
  const closed = (n) => (n + 1) * DAY - 1 <= asOf;
  const known = (seconds) => (seconds <= asOf ? isoTime(seconds) : null);
  const knownDay = (n) => (n !== null && n <= lastDay ? isoDay(n) : null);

  const { products, faultyOf } = makeProducts(seed, lastYear + 1);
  const eventCache = new Map();
  const events = (year) => {
    if (!eventCache.has(year)) eventCache.set(year, eventsOf(year, faultyOf));
    return eventCache.get(year);
  };
  // Tickets can be answered after the last day, so people are hired a little beyond it
  const people = makeStaff(seed, lastDay + 200, events);

  // ─── What does not change from day to day ───
  for (const r of C.REGIONS) emit('core.regions', [r.id, r.name, r.country, r.tax]);
  for (const s of C.STORES) {
    if (day(s.opened) <= lastDay) emit('core.stores', [s.id, `${COMPANY} ${s.city}`, s.city, s.region, s.format, s.area, s.opened, s.closed && knownDay(day(s.closed))]);
  }
  for (let n = START; n <= ymd(lastYear, 12, 31); n += 1) {
    const { year, month, weekday } = parts(n);
    const name = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][weekday];
    emit('core.calendar', [isoDay(n), name, weekday % 6 === 0, isoDay(ymd(year, month, 1)), year, Math.ceil(month / 3), month, month === 1 ? year - 1 : year, ((month + 10) % 12) + 1]);
  }
  for (const d of C.DEPARTMENTS) emit('hr.departments', [d.id, d.name]);
  for (const j of C.JOBS) emit('hr.jobs', [j.id, j.title, j.department]);
  for (const c of C.CATEGORIES) emit('product.categories', [c.id, c.name, c.department]);
  C.BRANDS.forEach((name, i) => emit('product.brands', [i + 1, name]));
  for (const s of C.SUPPLIERS) emit('supply.suppliers', [s.id, s.name, s.country, s.currency, s.lead]);
  for (const c of C.PAID_CHANNELS) emit('marketing.channels', [c.id, c.name, true]);
  for (const c of C.FREE_CHANNELS) emit('marketing.channels', [c.id, c.name, false]);
  for (const c of C.CARRIERS) emit('supply.carriers', [c.id, c.name]);
  for (const w of C.WAREHOUSES) emit('supply.warehouses', [w.id, w.name, w.city, w.opened]);
  for (const r of C.REGIONS) emit('supply.warehouse_regions', [r.id, r.warehouse]);
  for (const a of C.ACCOUNTS) emit('finance.accounts', [a.number, a.name, a.type]);

  for (const p of products) {
    if (p.introduced > lastDay) continue;
    emit('product.products', [p.id, `CA-${String(p.id).padStart(5, '0')}`, p.name, p.category.id, p.brand, p.supplier.id, p.colour, usd(p.cost), isoDay(p.introduced), knownDay(p.discontinued)]);
    p.prices.forEach((price, i) => {
      const next = p.prices[i + 1];
      if (price.from <= lastDay) emit('product.price_history', [p.id, isoDay(price.from), next && next.from <= lastDay ? isoDay(next.from - 1) : null, usd(price.cents)]);
    });
  }

  let absenceId = 0;
  for (const p of people) {
    if (p.hired > lastDay) continue;
    const gone = p.end <= lastDay;
    const email = `${plain(p.first)}.${plain(p.last)}.${p.id}@casa-alameda.example.com`;
    emit('hr.employees', [p.id, p.first, p.last, email, p.job.id, p.store?.id ?? null, p.manager, isoDay(p.hired), gone ? isoDay(p.end) : null, gone ? p.reason : null]);
    for (const s of p.salaries) if (s.from <= lastDay) emit('hr.salary_history', [p.id, isoDay(s.from), usd(s.cents), s.reason]);
  }

  for (let year = 2023; year <= lastYear; year += 1) {
    for (let quarter = 1; quarter <= 4; quarter += 1) {
      for (const c of C.PAID_CHANNELS) {
        const from = ymd(year, quarter * 3 - 2, 1);
        if (from <= lastDay) emit('marketing.campaigns', [campaignId(year, quarter, c), `${c.name} ${year} Q${quarter}`, c.id, isoDay(from), isoDay(monthEnd(year, quarter * 3))]);
      }
    }
    C.PROMOTIONS.forEach(([name, from, to, rate], i) => {
      if (ymd(year, ...from) <= lastDay) emit('sales.promotions', [promotionId(year, i), `${name} ${year}`, isoDay(ymd(year, ...from)), isoDay(ymd(year, ...to)), rate]);
    });
    for (const e of Object.values(events(year))) {
      if (e.from <= lastDay) emit('sample_meta.events', [e.code, isoDay(e.from), isoDay(e.to), e.subject, e.id, e.region ?? null, e.cause, e.effects]);
    }
  }

  // ─── State that moves with the days ───
  const byRegion = C.REGIONS.map(() => []);
  const stock = C.WAREHOUSES.map(() => new Map(products.map((p) => [p.id, { hand: 0, coming: 0, sold: 0 }])));
  const arrivals = new Map(); // day -> purchase order lines
  const rates = { USD: 1, ...C.CURRENCIES };
  const months = new Map(); // 'YYYY-MM' -> what the ledger needs
  const ids = { customer: 0, order: 0, line: 0, payment: 0, return: 0, review: 0, purchase: 0, purchaseLine: 0, shipment: 0, ticket: 0, entry: 0, journalLine: 0, budget: 0 };

  /** Sums of one month by store (0 is online). An amount can fall in a later month than the order. */
  const book = (n, what, store, cents) => {
    const key = isoDay(n).slice(0, 7);
    if (!months.has(key)) months.set(key, {});
    const sums = (months.get(key)[what] ??= new Map());
    sums.set(store, (sums.get(store) ?? 0) + cents);
  };

  const addCustomer = (r, n) => {
    ids.customer += 1;
    const region = C.REGIONS[r.pickCumulative(cumulate(REGION_ONLINE))];
    const list = byRegion[region.id - 1];
    // One in eight buys far more often than the others
    const tier = list.length % 8 === 0 ? 'gold' : r.weighted([['bronze', 75], ['silver', 25]]);
    list.push(ids.customer);
    const first = r.pick(C.FIRST_NAMES);
    const last = r.pick(C.LAST_NAMES);
    const phone = `+1-555-01${String(r.int(0, 99)).padStart(2, '0')}`;
    // A sign-up has a date but no time, so those of the current day are all there
    emit('crm.customers', [ids.customer, first, last, `${plain(first)}.${plain(last)}.${ids.customer}@example.com`, phone, region.id, r.int(1948, 2004), isoDay(n), r.weighted([['store', 45], ['web', 35], ['mobile_app', 20]]), tier, r.chance(0.62)]);
  };
  const pickCustomer = (r, region) => {
    const list = byRegion[region - 1];
    const at = Math.floor(r.next() * list.length);
    return list[r.chance(0.35) ? at - (at % 8) : at];
  };

  let share = new Float64Array(products.length); // of a day's demand, by product
  const setDemand = (n, promotion) => {
    const { month } = parts(n);
    const weights = products.map((p) => {
      if (p.introduced > n || (p.discontinued && p.discontinued <= n)) return 0;
      const pushed = promotion && (!promotion.categories || promotion.categories.includes(p.category.id)) ? 1.6 : 1;
      return p.popularity * p.category.demand * p.category.season[month - 1] * pushed;
    });
    const running = cumulate(weights);
    share = weights.map((w) => w / running.at(-1));
    return running;
  };

  /** Orders a day at a store, without chance. */
  const storeOrders = (store, n) => STORE_ORDERS * scale * store.size * MONTH_DEMAND[parts(n).month - 1] * storeGrowth(n);
  const onlineOrders = (n) => ONLINE_ORDERS * scale * MONTH_DEMAND[parts(n).month - 1] * onlineGrowth(n);
  const warehouseOrders = (warehouse, n) => {
    const regions = C.REGIONS.filter((x) => x.warehouse === warehouse.id).map((x) => x.id);
    const online = regions.reduce((sum, x) => sum + REGION_ONLINE[x - 1], 0) / 100;
    return C.STORES.filter((s) => regions.includes(s.region) && isOpen(s, n)).reduce((sum, s) => sum + storeOrders(s, n), 0) + onlineOrders(n) * online;
  };

  let activeOn = -1;
  let associates = new Map();
  const staffOn = (n) => {
    if (activeOn === n) return;
    activeOn = n;
    associates = new Map();
    for (const p of people) {
      if (p.hired > n) break;
      if (p.end < n) continue;
      if (p.job.id <= 3 && p.store) {
        if (!associates.has(p.store.id)) associates.set(p.store.id, []);
        associates.get(p.store.id).push(p.id);
      }
    }
  };
  const agentsByDay = new Map();
  const agentsOn = (n) => {
    if (!agentsByDay.has(n)) agentsByDay.set(n, people.filter((p) => p.job.id === 7 && p.hired <= n && p.end >= n).map((p) => p.id));
    return agentsByDay.get(n);
  };

  const addTicket = (r, customer, order, opened, topic, unhappy) => {
    ids.ticket += 1;
    const id = ids.ticket;
    const responded = opened + r.int(4, unhappy ? 900 : 420) * 60;
    const resolved = responded + r.int(20, unhappy ? 9000 : 3600) * 60;
    const available = agentsOn(Math.floor(opened / DAY));
    const agent = available.length ? r.pick(available) : null;
    const contact = r.weighted([['chat', 45], ['email', 30], ['phone', 25]]);
    const priority = unhappy ? r.weighted([['high', 5], ['normal', 5]]) : r.weighted([['low', 4], ['normal', 6]]);
    const answered = resolved + r.int(1, 72) * 3600;
    const score = r.weighted(unhappy ? [[1, 35], [2, 30], [3, 20], [4, 10], [5, 5]] : [[1, 3], [2, 6], [3, 16], [4, 38], [5, 37]]);
    const survey = r.chance(0.42);
    if (!happened(opened)) return;
    emit('service.tickets', [id, customer, order, agent, isoTime(opened), known(responded), known(resolved), contact, topic, priority]);
    if (survey && happened(answered)) emit('service.satisfaction_surveys', [id, isoTime(answered), score]);
  };

  const addOrder = (r, n, { store, region, channel, promotion, running, event }) => {
    const customer = store ? (r.chance(0.62) ? pickCustomer(r, region.id) : null) : pickCustomer(r, region.id);
    const shelf = stock[region.warehouse - 1];
    const wanted = r.weighted([[1, 42], [2, 28], [3, 16], [4, 9], [5, 5]]);
    const cancelled = !store && r.chance(0.022);
    const lines = [];
    for (let i = 0; i < wanted; i += 1) {
      const product = products[r.pickCumulative(running)];
      const quantity = r.weighted([[1, 78], [2, 15], [3, 4], [4, 3]]);
      const place = shelf.get(product.id);
      // Out of stock is a lost sale
      if (place.hand < quantity || lines.some((l) => l.product === product)) continue;
      const price = product.prices.findLast((p) => p.from <= n).cents;
      const promoted = promotion && (!promotion.categories || promotion.categories.includes(product.category.id));
      const gross = price * quantity;
      const discount = promoted ? Math.round(gross * promotion.rate) : 0;
      const net = gross - discount;
      lines.push({ product, quantity, price, discount, net, tax: Math.round(net * region.tax), promotion: promoted ? promotion.id : null });
      if (!cancelled) {
        place.hand -= quantity;
        place.sold += quantity;
      }
    }
    if (lines.length === 0) return null;

    ids.order += 1;
    const id = ids.order;
    const ordered = n * DAY + r.int(8 * 3600, 21.5 * 3600);
    const merchandise = lines.reduce((sum, l) => sum + l.net, 0);
    const tax = lines.reduce((sum, l) => sum + l.tax, 0);
    const shipping = store || merchandise >= 7500 ? 0 : 690;
    const total = merchandise + tax + shipping;
    const team = store ? (associates.get(store.id) ?? []) : [];
    const employee = team.length ? r.pick(team) : null;
    let campaign = null;
    let paid = null;
    if (!store && r.chance(0.42)) {
      paid = r.weighted(C.PAID_CHANNELS.map((c) => [c, c.share]));
      const { year, month } = parts(n);
      campaign = campaignId(year, Math.ceil(month / 3), paid);
    }
    const visible = happened(ordered);
    const cancelledNow = cancelled && happened(ordered + 7200); // two hours to cancel, always on the same day

    let status = store ? 'completed' : 'processing';
    let delivered = ordered;
    let late = false;
    let promised = n;
    if (!store) {
      const carrier = r.weighted(C.CARRIERS.map((c) => [c, c.id === 3 ? 2 : 4]));
      const shipped = ordered + r.int(6 * 3600, 40 * 3600);
      const slow = event.slowCarrier.id === carrier.id && event.slowCarrier.region === region.id && during(event.slowCarrier, n);
      const extra = r.int(5, 8);
      const unlucky = r.chance(0.05) ? r.int(2, 5) : 0;
      delivered = shipped + (r.int(...carrier.days) + (slow ? extra : unlucky)) * DAY + r.int(-4, 6) * 3600;
      promised = n + carrier.days[1] + 2;
      late = Math.floor(delivered / DAY) > promised;
      const freight = Math.round(carrier.cost * (0.8 + r.next() * 0.5) * (1 + 0.15 * (lines.length - 1)));
      if (!cancelled) {
        ids.shipment += 1;
        if (happened(shipped)) {
          status = happened(delivered) ? 'delivered' : 'shipped';
          emit('supply.shipments', [ids.shipment, id, carrier.id, region.warehouse, isoTime(shipped), isoDay(promised), known(delivered), usd(freight)]);
          book(Math.floor(shipped / DAY), 'freight', ONLINE, freight);
        }
      }
    }
    if (cancelledNow) status = 'cancelled';

    if (visible) {
      emit('sales.orders', [id, isoDay(n), isoTime(ordered), channel, store?.id ?? null, region.id, customer, employee, campaign, status, usd(merchandise), usd(shipping), usd(tax), usd(total)]);
    }
    const method = r.weighted(store ? [['card', 62], ['cash', 24], ['wallet', 14]] : [['card', 72], ['wallet', 28]]);
    const giftCard = r.chance(0.04) ? Math.min(total - 1, r.pick([2500, 5000, 10000])) : 0;
    for (const [how, cents] of [['gift_card', giftCard], [method, total - giftCard]]) {
      if (cents <= 0) continue;
      ids.payment += 1;
      if (visible) emit('sales.payments', [ids.payment, id, how, cancelledNow ? 'voided' : 'captured', isoTime(ordered), usd(cents)]);
    }

    const place = store?.id ?? ONLINE;
    if (!cancelled) {
      book(n, 'revenue', place, merchandise);
      book(n, 'tax', place, tax);
      book(n, 'shipping', place, shipping);
      book(n, 'cost', place, lines.reduce((sum, l) => sum + l.product.cost * l.quantity, 0));
    }
    const ready = Math.floor(delivered / DAY);
    let complained = false;
    for (const l of lines) {
      ids.line += 1;
      const line = ids.line;
      if (visible) emit('sales.order_lines', [line, id, l.product.id, l.promotion, l.quantity, usd(l.price), usd(l.discount), usd(l.net), usd(l.tax), usd(l.product.cost)]);
      const faulty = event.faultyProduct.id === l.product.id && during(event.faultyProduct, n);
      const returned = r.chance(faulty ? 0.5 : l.product.category.returns * (store ? 0.7 : 1.4) * (late ? 1.5 : 1));
      const returnedOn = ready + r.int(2, 24);
      const reason = faulty ? 'defective' : late && r.chance(0.4) ? 'late_delivery' : r.weighted([['changed_mind', 45], ['not_as_described', 28], ['defective', 15], ['damaged_in_transit', store ? 0 : 12]]);
      const reviewed = r.chance(0.09);
      const reviewedOn = ready + r.int(3, 40);
      const rating = r.weighted(faulty ? [[1, 60], [2, 30], [3, 10]] : returned ? [[1, 15], [2, 25], [3, 30], [4, 20], [5, 10]] : [[1, 3], [2, 5], [3, 14], [4, 36], [5, 42]]);
      const asks = r.chance(faulty ? 0.35 : returned ? 0.12 : 0.012);
      const asksAt = (ready + r.int(1, 6)) * DAY + r.int(9 * 3600, 20 * 3600);
      if (cancelled) continue;
      if (returned) {
        ids.return += 1;
        // A day without a time counts as over at its end
        if (closed(returnedOn)) {
          emit('sales.returns', [ids.return, line, isoDay(returnedOn), l.quantity, reason, usd(l.net), usd(l.tax)]);
          book(returnedOn, 'refund', place, l.net);
          book(returnedOn, 'refundTax', place, l.tax);
        }
      }
      if (reviewed && customer) {
        ids.review += 1;
        if (closed(reviewedOn)) emit('crm.product_reviews', [ids.review, line, l.product.id, customer, isoDay(reviewedOn), rating]);
      }
      if (asks && customer && !complained) {
        complained = true;
        addTicket(r, customer, id, asksAt, returned && !faulty ? 'return' : 'product', faulty);
      }
    }
    if (!store && !cancelled && r.chance(late ? 0.45 : 0.015)) {
      addTicket(r, customer, id, (late ? promised + 1 : n + 1) * DAY + r.int(9 * 3600, 20 * 3600), 'delivery', late);
    }
    return { paid: paid?.id ?? null };
  };

  // ─── Before the first day ───
  const accounts = Math.round(9000 * scale);
  for (let i = 0; i < accounts; i += 1) addCustomer(random(`${seed}:customer:${i}`), START - 1460 + Math.floor((1460 * i) / accounts));
  setDemand(START, null);
  let opening = 0;
  C.WAREHOUSES.forEach((w, i) => {
    const units = warehouseOrders(w, START) * UNITS_PER_ORDER;
    for (const p of products) {
      if (p.introduced >= START) continue;
      const place = stock[i].get(p.id);
      place.hand = 8 + Math.round(units * share[p.id - 1] * 55);
      opening += place.hand * p.cost;
    }
  });
  const addEntry = (n, type, description, lines) => {
    ids.entry += 1;
    emit('finance.journal_entries', [ids.entry, isoDay(n), type, description]);
    for (const [account, store, debit, credit] of lines) {
      if (!debit && !credit) continue;
      ids.journalLine += 1;
      emit('finance.journal_lines', [ids.journalLine, ids.entry, account, store || null, usd(debit), usd(credit)]);
    }
  };
  const CAPITAL = 600_000_000;
  addEntry(START, 'opening', 'Opening balance', [[1000, 0, CAPITAL, 0], [1200, 0, opening, 0], [3000, 0, 0, CAPITAL + opening]]);

  // ─── The days ───
  for (let n = START; n <= lastDay; n += 1) {
    const { year, month, date, weekday } = parts(n);
    const event = events(year);
    const r = random(`${seed}:day:${n}`);
    const last = n === monthEnd(year, month);

    for (const line of arrivals.get(n) ?? []) {
      const place = stock[line.warehouse - 1].get(line.product.id);
      place.hand += line.quantity;
      place.coming -= line.quantity;
      book(n, 'purchase', ONLINE, line.quantity * line.product.cost);
    }
    arrivals.delete(n);

    for (const currency of Object.keys(C.CURRENCIES)) {
      const usual = C.CURRENCIES[currency];
      rates[currency] = clamp(rates[currency] + (usual - rates[currency]) * 0.01 + usual * 0.005 * r.normal(), usual * 0.8, usual * 1.25);
      emit('finance.exchange_rates', [isoDay(n), currency, rates[currency].toFixed(6)]);
    }

    const signups = r.poisson(9 * scale * onlineGrowth(n));
    for (let i = 0; i < signups; i += 1) addCustomer(r, n);

    let promotion = null;
    C.PROMOTIONS.forEach(([, from, to, rate, categories, more], i) => {
      if (n >= ymd(year, ...from) && n <= ymd(year, ...to)) promotion = { id: promotionId(year, i), rate, categories, more };
    });
    const running = setDemand(n, promotion);
    const busy = promotion?.more ?? 1;
    staffOn(n);
    for (const store of C.STORES) {
      if (!isOpen(store, n)) continue;
      const o = random(`${seed}:orders:${n}:${store.id}`);
      const short = event.staffLeaving.id === store.id && during(event.staffLeaving, n) ? 0.65 : 1;
      const count = o.poisson(storeOrders(store, n) * WEEKDAY_STORE[weekday] * busy * short);
      for (let i = 0; i < count; i += 1) addOrder(o, n, { store, region: C.REGIONS[store.region - 1], channel: 'store', promotion, running, event });
    }
    const visits = new Map();
    const o = random(`${seed}:orders:${n}:online`);
    const count = o.poisson(onlineOrders(n) * WEEKDAY_ONLINE[weekday] * busy);
    const appShare = clamp(0.3 + (0.05 * (n - START)) / 365.25, 0.3, 0.6);
    for (let i = 0; i < count; i += 1) {
      const region = C.REGIONS[o.pickCumulative(cumulate(REGION_ONLINE))];
      const order = addOrder(o, n, { store: null, region, channel: o.chance(appShare) ? 'mobile_app' : 'web', promotion, running, event });
      const free = o.chance(0.6) ? 6 : 7;
      if (order) visits.set(order.paid ?? free, (visits.get(order.paid ?? free) ?? 0) + 1);
    }
    const general = r.poisson(3.5 * scale);
    for (let i = 0; i < general; i += 1) {
      const customer = pickCustomer(r, r.int(1, C.REGIONS.length));
      addTicket(r, customer, null, n * DAY + r.int(9 * 3600, 20 * 3600), r.weighted([['product', 40], ['billing', 20], ['loyalty', 25], ['store', 15]]), false);
    }

    if (closed(n)) {
      for (const c of C.PAID_CHANNELS) {
        const wasted = event.adWaste.id === c.id && during(event.adWaste, n) ? 2.5 : 1;
        const spend = Math.round(c.spend * scale * onlineGrowth(n) * MONTH_DEMAND[month - 1] * busy * wasted * (0.85 + r.next() * 0.3));
        const clicks = Math.round((spend / 100) * c.clicks * (0.9 + r.next() * 0.2));
        emit('marketing.campaign_daily', [campaignId(year, Math.ceil(month / 3), c), isoDay(n), usd(spend), Math.round(clicks * c.views * (0.9 + r.next() * 0.2)), clicks]);
        book(n, 'marketing', ONLINE, spend);
        addTraffic(r, n, c.id, clicks + (visits.get(c.id) ?? 0) * 3);
      }
      for (const c of C.FREE_CHANNELS) addTraffic(r, n, c.id, (visits.get(c.id) ?? 0) * r.int(28, 38) + r.int(20, 60));
    }

    if (weekday === 1) buy(r, n, event);
    // Sales of the last weeks fade, so that `sold` is about 28 days of sales
    for (const shelf of stock) for (const place of shelf.values()) place.sold *= 27 / 28;

    if ((weekday === 0 || last) && closed(n)) {
      C.WAREHOUSES.forEach((w, i) => {
        for (const p of products) {
          const place = stock[i].get(p.id);
          if (p.introduced <= n && (place.hand || place.coming || !p.discontinued || p.discontinued > n)) emit('supply.inventory_snapshots', [isoDay(n), w.id, p.id, place.hand, place.coming]);
        }
      });
    }
    if (month === 1 && date === 1) setBudget(year);
    if (last && closed(n)) closeMonth(n, year, month);
    takeAbsences(n, date, month, year);
  }

  function addTraffic(r, n, channel, sessions) {
    emit('marketing.web_traffic_daily', [isoDay(n), channel, sessions, Math.round(sessions * (2.6 + r.next())), Math.round(sessions * (0.08 + r.next() * 0.03))]);
  }

  /** Mondays: every product that will not last until the next delivery is ordered again. */
  function buy(r, n, event) {
    const ahead = MONTH_DEMAND[parts(n + 40).month - 1] / MONTH_DEMAND[parts(n).month - 1];
    C.WAREHOUSES.forEach((w, i) => {
      const units = warehouseOrders(w, n) * UNITS_PER_ORDER;
      const needed = new Map();
      for (const p of products) {
        if (p.introduced > n || (p.discontinued && p.discontinued <= n + 60)) continue;
        const place = stock[i].get(p.id);
        const season = p.category.season[parts(n + 40).month - 1] / p.category.season[parts(n).month - 1];
        const daily = Math.max(place.sold / 28, units * share[p.id - 1] * 0.8) * clamp(season * (ahead > 1 ? 1.05 : 1), 0.4, 1.7);
        if (place.hand + place.coming > daily * (p.supplier.lead + 16) + 3) continue;
        const quantity = Math.max(6, Math.ceil(daily * (p.supplier.lead + 45) - place.hand - place.coming));
        if (!needed.has(p.supplier)) needed.set(p.supplier, []);
        needed.get(p.supplier).push({ product: p, quantity, warehouse: w.id });
      }
      for (const [supplier, lines] of needed) {
        ids.purchase += 1;
        const late = event.lateSupplier.id === supplier.id && during(event.lateSupplier, n) ? r.int(40, 60) : 0;
        const received = n + Math.max(3, supplier.lead + r.int(-2, 4) + (r.chance(0.08) ? r.int(4, 12) : 0) + late);
        const rate = rates[supplier.currency];
        if (!arrivals.has(received)) arrivals.set(received, []);
        arrivals.get(received).push(...lines);
        for (const l of lines) stock[i].get(l.product.id).coming += l.quantity;
        emit('supply.purchase_orders', [ids.purchase, supplier.id, w.id, isoDay(n), isoDay(n + supplier.lead), knownDay(received), received <= lastDay ? 'received' : 'open', supplier.currency, rate.toFixed(6)]);
        for (const l of lines) {
          ids.purchaseLine += 1;
          emit('supply.purchase_order_lines', [ids.purchaseLine, ids.purchase, l.product.id, l.quantity, ((l.product.cost / 100) * rate).toFixed(2), usd(l.product.cost)]);
        }
      }
    });
  }

  function setBudget(year) {
    const first = ymd(year, 1, 1);
    for (let month = 1; month <= 12; month += 1) {
      const from = ymd(year, month, 1);
      const days = monthEnd(year, month) - from + 1;
      const add = (account, store, cents) => {
        ids.budget += 1;
        emit('finance.budgets', [ids.budget, isoDay(from), account, store, usd(Math.round(cents / 10000) * 10000)]);
      };
      for (const s of C.STORES) if (isOpen(s, first)) add(4000, s.id, storeOrders(s, from) * days * AVERAGE_ORDER * 1.04);
      add(4000, null, onlineOrders(from) * days * AVERAGE_ORDER * 1.04);
      const pay = people.filter((p) => p.hired <= first && p.end >= first).reduce((sum, p) => sum + p.salaries.findLast((s) => s.from <= first).cents, 0);
      add(6000, null, (pay / 12) * 1.05);
      add(6200, null, C.PAID_CHANNELS.reduce((sum, c) => sum + c.spend, 0) * scale * onlineGrowth(from) * MONTH_DEMAND[month - 1] * days * 1.05);
    }
  }

  function closeMonth(n, year, month) {
    const from = ymd(year, month, 1);
    const days = n - from + 1;
    const key = isoDay(n).slice(0, 7);
    const sums = months.get(key) ?? {};
    const of = (what, store) => sums[what]?.get(store) ?? 0;
    const places = [ONLINE, ...C.STORES.map((s) => s.id)];

    const pay = new Map();
    for (const p of people) {
      if (p.hired > n) break;
      const worked = Math.min(n, p.end) - Math.max(from, p.hired) + 1;
      if (worked <= 0) continue;
      const cents = Math.round((p.salaries.findLast((s) => s.from <= Math.max(from, p.hired)).cents / 12) * (worked / days));
      emit('hr.payroll', [p.id, isoDay(from), worked, usd(cents)]);
      pay.set(p.store?.id ?? 0, (pay.get(p.store?.id ?? 0) ?? 0) + cents);
    }

    addEntry(n, 'sales', `Sales of ${key}`, places.flatMap((s) => [
      [1000, s, of('revenue', s) + of('tax', s) + of('shipping', s), 0], [4000, s, 0, of('revenue', s)], [4100, s, 0, of('shipping', s)], [2200, s, 0, of('tax', s)],
    ]));
    addEntry(n, 'returns', `Refunds of ${key}`, places.flatMap((s) => [[4900, s, of('refund', s), 0], [2200, s, of('refundTax', s), 0], [1000, s, 0, of('refund', s) + of('refundTax', s)]]));
    addEntry(n, 'cost_of_sales', `Cost of goods sold in ${key}`, places.flatMap((s) => [[5000, s, of('cost', s), 0], [1200, s, 0, of('cost', s)]]));
    addEntry(n, 'purchases', `Goods received in ${key}`, [[1200, 0, of('purchase', 0), 0], [2000, 0, 0, of('purchase', 0)]]);
    addEntry(n, 'payroll', `Salaries of ${key}`, [...pay].sort((a, b) => a[0] - b[0]).flatMap(([s, cents]) => [[6000, s, cents, 0], [1000, s, 0, cents]]));
    addEntry(n, 'rent', `Store rent of ${key}`, C.STORES.filter((s) => isOpen(s, n)).flatMap((s) => {
      const cents = s.area * (s.region >= 4 ? 110 : 190);
      return [[6100, s.id, cents, 0], [1000, s.id, 0, cents]];
    }));
    addEntry(n, 'marketing', `Paid media of ${key}`, [[6200, 0, of('marketing', 0), 0], [2000, 0, 0, of('marketing', 0)]]);
    addEntry(n, 'freight', `Parcels of ${key}`, [[6300, 0, of('freight', 0), 0], [2000, 0, 0, of('freight', 0)]]);
    addEntry(n, 'supplier_payments', `Payments to suppliers in ${key}`, [[2000, 0, of('purchase', 0) + of('marketing', 0) + of('freight', 0), 0], [1000, 0, 0, of('purchase', 0) + of('marketing', 0) + of('freight', 0)]]);
    addEntry(n, 'sales_tax', `Sales tax paid for ${key}`, places.flatMap((s) => {
      const due = of('tax', s) - of('refundTax', s);
      return due >= 0 ? [[2200, s, due, 0], [1000, s, 0, due]] : [[1000, s, -due, 0], [2200, s, 0, -due]];
    }));
    months.delete(key);
  }

  /** One draw for each person and month, on a day of that month. */
  function takeAbsences(n, date, month, year) {
    if (date !== 1) return;
    for (const p of people) {
      if (p.hired > n) break;
      if (p.end < n + 32) continue;
      const r = random(`${seed}:absence:${p.id}:${year}-${month}`);
      if (!r.chance(0.28)) continue;
      const reason = r.weighted([['vacation', 50], ['illness', 35], ['family', 10], ['training', 5]]);
      const from = n + r.int(0, 22);
      const days = reason === 'vacation' ? r.int(2, 8) : r.int(1, 4);
      absenceId += 1;
      if (closed(from + days - 1)) emit('hr.absences', [absenceId, p.id, isoDay(from), days, reason]);
    }
  }
}

function campaignId(year, quarter, channel) {
  return (year - 2023) * 20 + (quarter - 1) * 5 + channel.id;
}
function promotionId(year, index) {
  return (year - 2023) * C.PROMOTIONS.length + index + 1;
}
