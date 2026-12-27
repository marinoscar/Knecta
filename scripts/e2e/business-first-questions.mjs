// What the stand-in model answers in the business-first journey (#1237): the
// questions of tests/e2e/specs/business-first.spec.ts. `needs` is its reply
// while the ontology has no data (which terms the question names), the rest the
// router's reply once it has: a fixed statement and the concepts it needs. Code
// decides from these what is refused, left out and recorded. No real model answers.
const need = (phrase, term) => ({ phrase, term });
const concept = (phrase, kind, mappedTo, essential) => ({ phrase, kind, mappedTo, derivedFrom: [], ...(essential === undefined ? {} : { essential }) });

const HELD = `SELECT vendor_master.vendor_name AS supplier, COUNT(contract.contract_no) AS contracts
FROM public.contract AS contract JOIN public.vendor_master AS vendor_master ON contract.vendor_no = vendor_master.vendor_no
GROUP BY vendor_master.vendor_name ORDER BY contracts DESC, supplier`;
const held = { sql: HELD, datasets: ['contract', 'vendor_master'], relationships: ['contract_to_vendor'] };

export const answers = [
  {
    key: 'english',
    text: 'How many contracts does each supplier hold, and what is its risk level?',
    needs: [need('contracts', 'Contract'), need('supplier', 'Supplier'), need('risk level', 'Supplier.risk_level')],
    ...held,
    router: {
      requiredConcepts: [concept('contracts', 'measure', 'contract'), concept('supplier', 'entity', 'vendor_master'), concept('risk level', 'attribute', null)],
    },
  },
  {
    key: 'spanish',
    text: '¿Qué contratos tiene cada proveedor?',
    needs: [need('contratos', 'Contract'), need('proveedor', 'Supplier')],
  },
  {
    key: 'partial',
    text: 'Which suppliers with a high risk level hold the most contracts?',
    ...held,
    router: {
      requiredConcepts: [
        concept('contracts', 'measure', 'contract', true),
        concept('suppliers', 'entity', 'vendor_master', true),
        concept('high risk level', 'filter_value', null, false),
      ],
    },
  },
];
