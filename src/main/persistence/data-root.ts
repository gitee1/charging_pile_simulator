import path from "node:path";

export interface DataRootInput {
  portable: boolean;
  userDataPath?: string;
  execPath?: string;
}

function requireAbsolute(value: string | undefined, field: string): string {
  if (!value || !path.isAbsolute(value))
    throw new TypeError(`${field} 必须是绝对路径`);
  return path.normalize(path.resolve(value));
}

export function resolveDataRoot(input: DataRootInput): string {
  if (input.portable) {
    const executable = requireAbsolute(input.execPath, "execPath");
    return path.normalize(path.resolve(path.dirname(executable), "data"));
  }
  return path.normalize(
    path.resolve(requireAbsolute(input.userDataPath, "userDataPath"), "data"),
  );
}
