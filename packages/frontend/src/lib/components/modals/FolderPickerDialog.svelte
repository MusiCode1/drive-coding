<script lang="ts">
import { untrack } from "svelte"
import { Dialog as BitsDialog } from "bits-ui"
import { getI18n, getSettings, getModals } from "$lib/context"
import { browseFolder } from "$lib/adapters/fs-browse"
import type { FsEntry } from "$lib/adapters/fs-browse"
import { fetchServerOptions } from "$lib/adapters/options"
import type { ServerOptions } from "$lib/adapters/options"
import FolderPickerPanel from "./FolderPickerPanel.svelte"
import {
  appendPathSegment,
  buildPathToBreadcrumbDepth,
  isFilesystemRoot,
  parentDirectoryPath,
  pathBreadcrumbs,
} from "$lib/util/folder-picker-path"
import {
  folderPickerStartPath,
  isAtPickerNavigationRoot,
  isPathUnderProjectRoot,
  pickerNavigationRoot,
} from "$lib/util/project-root-cwd"

let { startPath = "" }: { startPath?: string } = $props()

const t = getI18n().t
const settings = getSettings()
const modals = getModals()

let serverOptions = $state<ServerOptions | null>(null)
let currentPath = $state(settings.lastCwd || "")
let entries = $state<FsEntry[]>([])
let loading = $state(false)
let error = $state<string | null>(null)
let showHidden = $state(false)

const projectRoots = $derived(serverOptions?.projectRoots ?? [])
const navigationRoot = $derived(pickerNavigationRoot(currentPath, projectRoots))
const breadcrumbs = $derived(pathBreadcrumbs(currentPath))

$effect(() => {
  const isOpen = modals.folderOpen
  untrack(() => {
    if (isOpen) {
      showHidden = false
      void openAtStart()
    }
  })
})

async function openAtStart() {
  try {
    serverOptions = await fetchServerOptions()
  } catch {
    serverOptions = { homeDir: "" }
  }
  currentPath = folderPickerStartPath(serverOptions, settings.lastCwd, startPath) || ""
  await loadFolder(currentPath)
}

async function loadFolder(path: string) {
  if (!path) return
  loading = true
  error = null
  try {
    const result = await browseFolder(path, showHidden)
    currentPath = result.path
    entries = result.entries.filter((e) => e.isDir)
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  } finally {
    loading = false
  }
}

function navigateToDepth(index: number) {
  let path = buildPathToBreadcrumbDepth(currentPath, index)
  const root = navigationRoot
  if (root !== null && !isPathUnderProjectRoot(path, root)) path = root
  void loadFolder(path)
}

function navigateUp() {
  const root = navigationRoot
  if (root !== null && isAtPickerNavigationRoot(currentPath, root)) return
  let parent = parentDirectoryPath(currentPath)
  if (root !== null && !isPathUnderProjectRoot(parent, root)) parent = root
  void loadFolder(parent)
}

function canNavigateUp(): boolean {
  if (currentPath === "" || isFilesystemRoot(currentPath)) return false
  const root = navigationRoot
  if (root !== null && isAtPickerNavigationRoot(currentPath, root)) return false
  return true
}
</script>

<BitsDialog.Root open={modals.folderOpen} onOpenChange={(open) => { modals.folderOpen = open }}>
  <BitsDialog.Portal>
    <BitsDialog.Overlay class="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm" />
    <BitsDialog.Content class="fixed inset-0 z-50 flex items-center justify-center p-4">
      <FolderPickerPanel
        title={t("modal.folder.title")}
        closeLabel={t("modal.close")}
        onClose={() => { modals.folderOpen = false }}
        {breadcrumbs}
        {entries}
        {currentPath}
        {loading}
        {error}
        {showHidden}
        canGoUp={canNavigateUp()}
        labels={{
          loading: t("modal.folder.loading"),
          error: t("modal.folder.error"),
          showHidden: t("modal.folder.showHidden"),
          pick: t("modal.folder.pick"),
        }}
        onToggleHidden={() => { showHidden = !showHidden; void loadFolder(currentPath) }}
        onNavigateDepth={navigateToDepth}
        onNavigateUp={navigateUp}
        onNavigateTo={(name) => void loadFolder(appendPathSegment(currentPath, name))}
        onPick={() => { settings.setLastCwd(currentPath); modals.closeFolder() }}
      />
    </BitsDialog.Content>
  </BitsDialog.Portal>
</BitsDialog.Root>