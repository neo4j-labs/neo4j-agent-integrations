import { namsCall, type RestConfig } from './rest';

interface PropertyDef {
  name: string;
  type: string;
  required?: boolean;
}

export interface EntityTypeDef {
  label: string;
  pole_type: 'PERSON' | 'ORGANIZATION' | 'LOCATION' | 'EVENT' | 'OBJECT';
  subtype?: string;
  description?: string;
  properties: PropertyDef[];
}

export interface RelationshipDef {
  type: string;
  source: string;
  target: string;
}

export interface OntologyDocument {
  domain: { id: string; name: string; description?: string; tagline?: string; emoji?: string };
  entity_types: EntityTypeDef[];
  relationships: RelationshipDef[];
  extraction_aliases?: Record<string, string>;
}

export interface GraphSchema {
  nodes: { label: string }[];
  relationships: string[];
}

export interface Extraction {
  entities: { name: string; type: string }[];
  relationships: { source: string; type: string; target: string }[];
}

const name = (required = true): PropertyDef => ({ name: 'name', type: 'string', ...(required ? { required: true } : {}) });
const summary: PropertyDef = { name: 'summary', type: 'string' };

export const DEFAULT_ONTOLOGY = 'nams-default';

export const companiesOntology: OntologyDocument = {
  domain: {
    id: 'companies',
    name: 'Companies',
    description: 'People, organizations, places and industries, with the labels and relationship types of the Neo4j companies knowledge graph.',
    tagline: 'Company research',
    emoji: '🏢',
  },
  entity_types: [
    { label: 'Organization', pole_type: 'ORGANIZATION', description: 'A company, fund, agency or other organization', properties: [name(), summary] },
    { label: 'Person', pole_type: 'PERSON', description: 'A named person: the user, an executive, a board member, an investor', properties: [name(), summary] },
    { label: 'City', pole_type: 'LOCATION', description: 'A city or town', properties: [name()] },
    { label: 'Country', pole_type: 'LOCATION', description: 'A country', properties: [name()] },
    { label: 'IndustryCategory', pole_type: 'OBJECT', subtype: 'ABSTRACT', description: 'An industry, sector or market segment', properties: [name()] },
  ],
  relationships: [
    { type: 'HAS_CEO', source: 'Organization', target: 'Person' },
    { type: 'HAS_BOARD_MEMBER', source: 'Organization', target: 'Person' },
    { type: 'HAS_INVESTOR', source: 'Organization', target: 'Person' },
    { type: 'HAS_INVESTOR', source: 'Organization', target: 'Organization' },
    { type: 'HAS_SUBSIDIARY', source: 'Organization', target: 'Organization' },
    { type: 'HAS_COMPETITOR', source: 'Organization', target: 'Organization' },
    { type: 'HAS_SUPPLIER', source: 'Organization', target: 'Organization' },
    { type: 'HAS_CATEGORY', source: 'Organization', target: 'IndustryCategory' },
    { type: 'IN_CITY', source: 'Organization', target: 'City' },
    { type: 'IN_COUNTRY', source: 'City', target: 'Country' },
    { type: 'HAS_PARENT', source: 'Person', target: 'Person' },
    { type: 'HAS_CHILD', source: 'Person', target: 'Person' },
    { type: 'WORKS_FOR', source: 'Person', target: 'Organization' },
    { type: 'INTERESTED_IN', source: 'Person', target: 'Organization' },
    { type: 'INTERESTED_IN', source: 'Person', target: 'IndustryCategory' },
  ],
};

const triple = (r: RelationshipDef) => `(:${r.source})-[:${r.type}]->(:${r.target})`;
const split = (mine: string[], theirs: string[]) => ({
  shared: mine.filter((x) => theirs.includes(x)),
  memoryOnly: mine.filter((x) => !theirs.includes(x)),
  graphOnly: theirs.filter((x) => !mine.includes(x)),
});

export function alignWithGraph(ontology: Pick<OntologyDocument, 'entity_types' | 'relationships'>, schema: GraphSchema) {
  return {
    labels: split(ontology.entity_types.map((t) => t.label), schema.nodes.map((n) => n.label)),
    relationships: split([...new Set(ontology.relationships.map(triple))], schema.relationships),
  };
}

export async function activeOntology(config: RestConfig) {
  const { ontology, version } = await namsCall<{ ontology: OntologyDocument; version: { id: string; ontology_id: string; revision: number; validation_mode: string } }>(config, 'GET', '/ontologies/active');
  return { document: ontology, versionId: version.id, ontologyId: version.ontology_id, revision: version.revision, validationMode: version.validation_mode };
}

export async function previewExtraction(config: RestConfig, text: string, ontology?: OntologyDocument): Promise<Extraction> {
  const result = await namsCall<Partial<Extraction>>(config, 'POST', '/ontologies/preview', { text, ...(ontology ? { ontology } : {}) });
  return { entities: result.entities ?? [], relationships: result.relationships ?? [] };
}

type Summary = { id: string; name: string; is_system: boolean; is_active: boolean };
type Version = { id: string; revision: number };

const listOntologies = async (config: RestConfig) => (await namsCall<{ ontologies: Summary[] }>(config, 'GET', '/ontologies')).ontologies;

const activate = (config: RestConfig, versionId: string) => namsCall<Version>(config, 'POST', '/ontologies/active', { version_id: versionId });

export const ONTOLOGIES = ['default', 'companies'] as const;
export type OntologyChoice = (typeof ONTOLOGIES)[number];

const latestVersion = async (config: RestConfig, ontologyId: string) => {
  const { versions } = await namsCall<{ versions: Version[] }>(config, 'GET', `/ontologies/${ontologyId}`);
  return [...versions].sort((a, b) => b.revision - a.revision)[0];
};

export async function useOntology(config: RestConfig, choice: OntologyChoice, { update = false } = {}) {
  const wanted = choice === 'default' ? DEFAULT_ONTOLOGY : companiesOntology.domain.id;
  const existing = (await listOntologies(config)).find((o) => o.name === wanted && o.is_system === (choice === 'default'));
  if (choice === 'default' && !existing) throw new Error(`NAMS lists no ${DEFAULT_ONTOLOGY} ontology`);
  const body = { ontology: companiesOntology, validation_mode: 'permissive', message: 'Companies graph labels and relationship types, for the Mastra agent' };
  const version = !existing
    ? await namsCall<Version>(config, 'POST', '/ontologies', body)
    : update && choice === 'companies'
      ? await namsCall<Version>(config, 'PUT', `/ontologies/${existing.id}`, body)
      : await latestVersion(config, existing.id);
  await activate(config, version.id);
  return { name: wanted, versionId: version.id, revision: version.revision, created: !existing };
}
