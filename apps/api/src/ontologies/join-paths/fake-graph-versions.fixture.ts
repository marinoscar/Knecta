/** For specs without a database: every ontology stays at graph version 0, so what was loaded stays current. */
export const unchangedGraphs = { ontology: { findUnique: async () => ({ graphVersion: 0 }) } } as any;
