/** A project uses these folders in place. Only an explicit true requests write access. */
export interface ProjectDirectory {
  path: string;
  editable: boolean;
}
