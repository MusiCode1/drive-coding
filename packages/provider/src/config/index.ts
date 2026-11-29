// getBinaryCache (slice cli-bin-resolution-unify): המטמון המשותף לגילוי ול-spawn.
// הצרכן היחיד הוא http-cli-availability, שמעביר אותו ל-detectAvailableClis כדי
// שהגילוי וה-spawn יראו אותם נתיבים.
//
// ⚠️ **אין לחווט אותו לרענון-קונפיג.** `cli-specs-hot-reload` שקל זאת ו**דחה** אחרי
// שני סבבי אימות: מפתח המטמון כולל את `bin`, ולכן שינוי-קונפיג מייצר מפתח אחר
// והפתירה טרייה ממילא; בנוסף המטמון מאמת `existsSync` בכל פגיעה ואינו שומר
// שליליים. כלומר הכשל שחיווט כזה אמור למנוע **אינו אפשרי**, ואי-אפשר לכתוב לו
// טסט מבחין. `getBinaryCache().clear()` בתוך invalidateCache() יתקמפל ויעבור את
// כל השערים — ועדיין יהיה קוד מת.
export { resolveVendoredAcpBridge } from "./acp-bridge.js"
export type { CliCommand } from "./cli-config.js"
export {
  getBinaryCache,
  getCliCommand,
  getCliSpec,
  getEffectiveCliKinds,
  getEffectiveCliSpecs,
} from "./cli-config.js"
export type { CliSpecOverride, CliSpecsOverride } from "./cli-config-file.js"
export {
  invalidateCache,
  loadCliSpecsOverride,
  onConfigChange,
  resolveCliSpecsPath,
  stopWatching,
} from "./cli-config-file.js"
export type { SessionMetaConflict } from "./session-meta-merge.js"
export { deepMergeSessionMeta } from "./session-meta-merge.js"
export type { ToolCatalogEntry } from "./tool-catalog.js"
export { getToolCatalogRules } from "./tool-catalog.js"
export type {
  DefaultToolOutputMapping,
  EffectiveToolOutputMapping,
  JsonPath,
  JsonPathSegment,
  ToolOutputField,
  ToolOutputFieldPaths,
  ToolOutputMappingOverride,
  VerifiedAgainst,
} from "./tool-output-mappings.js"
export {
  getEffectiveToolOutputMappings,
  getToolOutputRules,
  TOOL_OUTPUT_FIELDS,
} from "./tool-output-mappings.js"
