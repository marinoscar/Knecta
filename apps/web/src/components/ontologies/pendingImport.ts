/**
 * The ontology file chosen in "New ontology", carried to the ontology's page
 * (#1295). In memory only: the file is content and can be 10 MB, so it goes
 * neither into the router state nor into browser storage. A reload forgets it.
 */
const files = new Map<string, File>();

export function putPendingImport(ontologyId: string, file: File): void {
  files.set(ontologyId, file);
}

/** The file of an ontology, once. */
export function takePendingImport(ontologyId: string): File | undefined {
  const file = files.get(ontologyId);
  files.delete(ontologyId);
  return file;
}
