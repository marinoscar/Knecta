// What the stand-in model answers in the access control flow (#1386): one
// statement over one table. The second question is refused by Knecta before any
// model call, so it has no reply.
export const answers = [
  {
    key: 'first',
    text: 'How many vendors are there in each country?',
    sql: `SELECT cntry_cd AS country, COUNT(*) AS vendors FROM public.vendor_master AS vendor_master GROUP BY cntry_cd ORDER BY country`,
    datasets: ['vendor_master'],
    relationships: [],
  },
];
