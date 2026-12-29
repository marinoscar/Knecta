// Things that go wrong every year, each with a cause in one domain and effects in
// others. They come back each year with another subject, so that at any moment the
// last twelve months hold one of each. This is the answer key of the data: it is
// stored in schema sample_meta only.
import { CARRIERS, COFFEES, COMPANY, ORIGINS, PAID_CHANNELS, REGIONS, ROASTERIES, SHOPS, itemOf } from './company.mjs';
import { ymd } from './dates.mjs';

const turn = (list, year) => list[(((year - 2024) % list.length) + list.length) % list.length];

export function eventsOf(year) {
  const origin = ORIGINS[turn([4, 1, 2], year) - 1];
  const channel = PAID_CHANNELS[turn([2, 5, 1, 4], year) - 1];
  const coffee = COFFEES[turn([3, 1, 4, 5], year)];
  const roastery = turn(ROASTERIES, year);
  const shop = SHOPS[turn([5, 14, 10, 2, 15], year) - 1];
  const region = REGIONS[turn([3, 5, 2, 1, 4], year) - 1];
  const carrier = turn(CARRIERS, year);
  const coffees = COFFEES.filter((c) => c.origin === origin.id).map((c) => c.name).join(', ');
  return {
    lateCoffee: {
      code: 'late_coffee', from: ymd(year, 1, 5), to: ymd(year, 3, 20), id: origin.id, subject: `${origin.name} green coffee`,
      cause: `Green coffee from ${origin.name} contracted in this period waits at the port and arrives 65 to 80 days late.`,
      effects: `supply: late green shipments, no green coffee of ${origin.name} to roast, no ${coffees} in stock from March to May; web and pos: lost sales of it.`,
    },
    adWaste: {
      code: 'ad_waste', from: ymd(year, 5, 1), to: ymd(year, 6, 15), id: channel.id, subject: channel.name,
      cause: `Spend on ${channel.name} is 3 times the usual, with no more orders.`,
      effects: 'marketing: spend up, revenue per dollar down; erp: marketing expense up in May and June.',
    },
    badRoast: {
      code: 'bad_roast', from: ymd(year, 7, 1), to: ymd(year, 8, 20), id: itemOf(coffee.key).id, key: coffee.key, roastery: roastery.id, region: null,
      subject: `${coffee.name} from ${roastery.name}`,
      cause: `${roastery.name} burns the batches of ${coffee.name} roasted in this period.`,
      effects: 'supply: low cupping scores of these batches; web: refunds for taste, cancelled subscriptions; crm: ratings of 1 and 2; service: product tickets.',
    },
    staffLeaving: {
      code: 'staff_leaving', from: ymd(year, 9, 5), to: ymd(year, 10, 31), id: shop.id, subject: `${COMPANY} ${shop.name}`,
      cause: `Most baristas of ${COMPANY} ${shop.name} leave in September.`,
      effects: 'hr: terminations; pos: waiting times twice as long and about 30% fewer sales in that shop in September and October; crm: low visit ratings.',
    },
    slowCarrier: {
      code: 'slow_carrier', from: ymd(year, 11, 15), to: ymd(year, 12, 20), id: carrier.id, region: region.id, subject: `${carrier.name} in the ${region.name} region`,
      cause: `${carrier.name} needs 5 to 8 more days for parcels to the ${region.name} region.`,
      effects: 'supply: late deliveries; service: delivery tickets and low satisfaction; web: refunds for late delivery.',
    },
  };
}

export const during = (event, n) => n >= event.from && n <= event.to;
