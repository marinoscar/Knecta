// What the stand-in model answers in the journey from a connection to an answer
// (#1515): the question of tests/e2e/specs/connection-to-answer.spec.ts. A fixed
// statement over the two tables of the semantic model, and the concepts it needs.
// No real model answers.
const concept = (phrase, kind, mappedTo) => ({ phrase, kind, mappedTo, derivedFrom: [] });

const HELD = `SELECT vendor_master.vendor_name AS supplier, COUNT(contract.contract_no) AS contracts
FROM public.contract AS contract JOIN public.vendor_master AS vendor_master ON contract.vendor_no = vendor_master.vendor_no
GROUP BY vendor_master.vendor_name ORDER BY contracts DESC, supplier`;

export const answers = [
  {
    key: 'contracts',
    text: 'How many contracts does each supplier hold?',
    sql: HELD,
    datasets: ['contract', 'vendor_master'],
    relationships: ['contract_to_vendor'],
    router: { requiredConcepts: [concept('contracts', 'measure', 'contract'), concept('supplier', 'entity', 'vendor_master')] },
  },
];
