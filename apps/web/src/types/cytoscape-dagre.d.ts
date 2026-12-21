// cytoscape-dagre ships no type definitions: it is a Cytoscape extension
// registered with `cytoscape.use(dagre)`.
declare module 'cytoscape-dagre' {
  import type { Ext } from 'cytoscape';

  const dagre: Ext;
  export default dagre;
}
