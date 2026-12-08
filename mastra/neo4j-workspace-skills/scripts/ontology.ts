import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { namsConfig, neo4jSandboxEnv, projectRoot } from '../src/config';
import { describeError } from '../src/memory/nams';
import {
  activeOntology,
  alignWithGraph,
  companiesOntology,
  ONTOLOGIES,
  previewExtraction,
  useOntology,
  type Extraction,
  type OntologyChoice,
  type GraphSchema,
  type OntologyDocument,
} from '../src/memory/ontology';

const SAMPLE = 'I cover EV battery suppliers for a fund in Munich. Siemens is headquartered in Munich, Germany and competes with ABB. Roland Busch is the CEO of Siemens.';

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(name);
const use = flag('--use') ? argv[argv.indexOf('--use') + 1] : undefined;
const text = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--use').join(' ').trim() || SAMPLE;

if (use !== undefined && !ONTOLOGIES.includes(use as OntologyChoice)) {
  console.log(`FAIL --use must be one of ${ONTOLOGIES.join(', ')}`);
  process.exit(1);
}

const config = namsConfig();
if (!config) {
  console.log('FAIL NAMS is off: set NAMS_API_KEY and leave NAMS_MEMORY unset');
  process.exit(1);
}

function graphSchema(): GraphSchema {
  const run = spawnSync('node', [join(projectRoot, 'skills', 'neo4j-cypher', 'scripts', 'schema.mjs')], { env: { ...process.env, ...neo4jSandboxEnv() }, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`reading the companies graph schema failed: ${run.stderr.trim() || run.stdout.trim()}`);
  return JSON.parse(run.stdout);
}

const list = (items: string[]) => (items.length ? items.join(', ') : '(none)');

function describe(title: string, document: Pick<OntologyDocument, 'entity_types' | 'relationships'>, schema: GraphSchema) {
  const { labels, relationships } = alignWithGraph(document, schema);
  console.log(`\n${title}`);
  console.log(`  entity types           ${list(document.entity_types.map((t) => t.label))}`);
  console.log(`  relationship types     ${list([...new Set(document.relationships.map((r) => r.type))])}`);
  console.log(`  labels also in the graph         ${labels.shared.length} of ${document.entity_types.length}: ${list(labels.shared)}`);
  console.log(`  relationships also in the graph  ${relationships.shared.length} of ${relationships.shared.length + relationships.memoryOnly.length}`);
  console.log(`  only in memory         ${list(relationships.memoryOnly)}`);
  console.log(`  only in the graph      ${list([...labels.graphOnly.map((l) => `:${l}`), ...relationships.graphOnly])}`);
}

function show(title: string, { entities, relationships }: Extraction) {
  console.log(`\n${title}`);
  console.log(`  entities       ${list(entities.map((e) => `${e.type}:${e.name}`))}`);
  console.log(`  relationships  ${list(relationships.map((r) => `(${r.source})-[${r.type}]->(${r.target})`))}`);
}

try {
  if (use) {
    const now = await useOntology(config, use as OntologyChoice, { update: flag('--update') });
    console.log(`ok   ${now.name} ${now.created ? 'created and ' : ''}activated (revision ${now.revision}, version ${now.versionId})`);
    console.log('     New messages are extracted with it. Entities already stored keep their types.\n');
  }

  const active = await activeOntology(config);
  const schema = graphSchema();
  console.log(`Active ontology in this NAMS workspace: ${active.document.domain.id} (revision ${active.revision}, ${active.validationMode})`);
  describe(`Active ontology "${active.document.domain.id}" against the companies graph`, active.document, schema);
  if (active.document.domain.id !== companiesOntology.domain.id) describe('Companies ontology (in this repo, not active) against the companies graph', companiesOntology, schema);

  if (flag('--preview')) {
    console.log(`\nText: ${text}`);
    const [now, domain] = await Promise.all([previewExtraction(config, text), previewExtraction(config, text, companiesOntology)]);
    show(`Extracted with the active ontology (${active.document.domain.id}); nothing is saved`, now);
    show('Extracted with the companies ontology; nothing is saved', domain);
  }
} catch (error) {
  console.log(`FAIL ${describeError(error)}`);
  process.exit(1);
}
