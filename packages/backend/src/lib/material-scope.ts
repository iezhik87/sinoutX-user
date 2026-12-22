// Shared visibility for material projections. Caller still checks membership.
// Only explicitly unassigned records can bypass the project relation.
export function materialProject(workspaceId?:string){
  return {workspaceId,trashedAt:null,OR:[{moduleId:null},{moduleId:{not:'memory'}}]}
}

export function workspaceMaterial(workspaceId:string){
  return {workspaceId,OR:[{projectId:null},{project:materialProject(workspaceId)}]}
}
