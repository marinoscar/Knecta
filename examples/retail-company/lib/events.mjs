// Things that go wrong every year, each with a cause in one domain and effects in
// others. They come back each year with another supplier, product or store, so
// that at any moment the last twelve months hold one of each. This is the answer
// key of the data: it is stored in schema sample_meta only.
import { CARRIERS, PAID_CHANNELS, REGIONS, STORES, SUPPLIERS } from './company.mjs';
import { ymd } from './dates.mjs';

const turn = (list, year) => list[(((year - 2023) % list.length) + list.length) % list.length];
const LATE_SUPPLIERS = [3, 5, 9, 1, 8];
const CARELESS_STORES = [6, 14, 4, 10, 18];

/** `productOf(year)` returns the faulty product of that year. */
export function eventsOf(year, productOf) {
  const supplier = SUPPLIERS[turn(LATE_SUPPLIERS, year) - 1];
  const store = STORES[turn(CARELESS_STORES, year) - 1];
  const channel = PAID_CHANNELS[turn([1, 0, 4, 3], year)];
  const region = turn(REGIONS, year);
  const carrier = turn(CARRIERS, year);
  const product = productOf(year);
  return {
    adWaste: {
      code: 'ad_waste', from: ymd(year, 2, 1), to: ymd(year, 3, 31), id: channel.id, subject: channel.name,
      cause: `Spend on ${channel.name} is 2.5 times the usual, with no more orders.`,
      effects: 'marketing: spend up, revenue per dollar down; finance: marketing expense up in February and March.',
    },
    lateSupplier: {
      code: 'late_supplier', from: ymd(year, 3, 10), to: ymd(year, 5, 20), id: supplier.id, subject: supplier.name,
      cause: `Purchase orders placed with ${supplier.name} arrive 40 to 60 days late.`,
      effects: 'supply: late receipts, products of this supplier out of stock from April to July; sales: fewer units of them.',
    },
    faultyProduct: {
      code: 'faulty_product', from: ymd(year, 6, 15), to: ymd(year, 8, 31), id: product.id, subject: product.name,
      cause: `Units of ${product.name} sold in this period are faulty.`,
      effects: 'sales: about half of the units are returned as defective; crm: ratings of 1 and 2; service: product tickets.',
    },
    staffLeaving: {
      code: 'staff_leaving', from: ymd(year, 9, 5), to: ymd(year, 10, 31), id: store.id, subject: `Casa Alameda ${store.city}`,
      cause: `Most sales associates of Casa Alameda ${store.city} leave in September.`,
      effects: 'hr: terminations; sales: about 35% fewer orders in that store in September and October.',
    },
    slowCarrier: {
      code: 'slow_carrier', from: ymd(year, 11, 15), to: ymd(year, 12, 20), id: carrier.id, region: region.id, subject: `${carrier.name} in ${region.name}`,
      cause: `${carrier.name} needs 5 to 8 more days for parcels to ${region.name}.`,
      effects: 'supply: late deliveries; service: delivery tickets and low satisfaction.',
    },
  };
}

export const during = (event, n) => n >= event.from && n <= event.to;
