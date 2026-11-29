import { readdirSync, readFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import ts from "typescript"

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : []
  })
}

function importedModules(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest)
  const imports: string[] = []
  function visit(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        imports.push(node.moduleSpecifier.text)
      }
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const specifier = node.arguments[0]
      if (specifier && ts.isStringLiteralLike(specifier)) imports.push(specifier.text)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      if (ts.isStringLiteralLike(node.argument.literal)) imports.push(node.argument.literal.text)
    }
    node.forEachChild(visit)
  }
  source.forEachChild(visit)
  return imports
}

function targetsPackage(specifier: string, file: string, root: string, name: string): boolean {
  const alias = `@drive-coding/${name}`
  if (specifier === alias || specifier.startsWith(`${alias}/`)) return true
  if (!specifier.startsWith(".") && !isAbsolute(specifier)) return false
  const target = relative(resolve(root, "..", "..", name), resolve(dirname(file), specifier))
  return target === "" || (!isAbsolute(target) && target !== ".." && !target.startsWith(`..${sep}`))
}

export function scanBoundaryViolations(root: string): string[] {
  const violations: string[] = []
  for (const file of sourceFiles(root).sort()) {
    const path = relative(root, file).split(sep).join("/")
    for (const specifier of importedModules(file)) {
      const backend = targetsPackage(specifier, file, root, "backend")
      const provider =
        !path.startsWith("host/") && targetsPackage(specifier, file, root, "provider")
      if (backend || provider) violations.push(`${path}: ${specifier}`)
    }
  }
  return violations
}
