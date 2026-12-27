/** Suggestions for "Supplier management" (#1237): Supplier holds Contract, and both have a table. */
import type { DatasetSuggestion, MappingSuggestion } from '../../services/connectData';

export const vendorTable: DatasetSuggestion = {
  dataset: 'vendor_master', strength: 'strong', reasons: ['other_name', 'fields_fit'],
  attributes: [
    { attribute: 'number', displayName: 'Supplier number', field: 'vendor_no', strength: 'strong', reasons: ['key'] },
    { attribute: 'country', displayName: 'Country', field: 'cntry_cd', strength: 'check', reasons: ['description', 'similar_field'] },
    { attribute: 'risk', displayName: 'Risk level', field: null, strength: 'none', reasons: ['no_field'] },
  ],
  relationships: [
    { name: 'holds', verb: 'holds', concept: 'Contract', semanticRelationship: 'contract_to_vendor', strength: 'strong', reasons: ['declared'] },
    { name: 'rated_by', verb: 'is rated by', concept: 'RiskAssessment', semanticRelationship: null, strength: 'none', reasons: ['target_has_no_table'] },
  ],
};
export const contractTable: DatasetSuggestion = {
  dataset: 'contract', strength: 'strong', reasons: ['same_name'],
  attributes: [{ attribute: 'number', displayName: 'Contract number', field: 'contract_no', strength: 'strong', reasons: ['key'] }],
  relationships: [],
};
export const supplier: MappingSuggestion = { concept: 'Supplier', displayName: 'Supplier', status: 'none', suggestion: vendorTable, alternatives: [] };
export const contract: MappingSuggestion = { concept: 'Contract', displayName: 'Contract', status: 'none', suggestion: contractTable, alternatives: [] };
export const riskAssessment: MappingSuggestion = { concept: 'RiskAssessment', displayName: 'Risk assessment', status: 'none', suggestion: null, alternatives: [] };
export const suggestions = [contract, riskAssessment, supplier];
export const joins = [{ name: 'contract_to_vendor', from: 'contract', to: 'vendor_master' }];
