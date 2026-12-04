<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { FileOperation } from '../../../../../packages/farm-protocol/src/control-actions.ts'
import { MAX_PRINTER_DOWNLOAD_BYTES } from '../../../../../packages/farm-protocol/src/file-list.ts'
import {
  createFilesSession,
  type FilesState,
  type PrinterFile,
} from '../../utils/files-view-session.ts'
import {
  uploadFile,
  validateLibraryUpload,
  type StorageMode,
} from '../../utils/library-view.ts'
import { printableEntry } from '../../utils/files-view.ts'
import { visibleEntries } from '../../utils/orca-file-browser/list.ts'
import { isU1Model } from '../../utils/orca-u1-materials/view.ts'
import { readU1SlicerTools } from '../../../../../packages/shared/src/orca-u1/u1-slicer-tools.ts'
import {
  u1TopView,
  type U1TopView,
} from '../../../../../packages/shared/src/orca-u1/u1-top-view.ts'
import U1FilePreview from './U1FilePreview.vue'

const props = defineProps<{
  printerKey: string
  farmId: string
  agentId: string
  model?: string
  canSave: boolean
  connect: Parameters<typeof createFilesSession>[0]['connect']
  enabled: boolean
  canEdit: boolean
  canPrint: boolean
}>()
const emit = defineEmits<{
  'file-op': [args: FileOperationInput, event: Event]
  print: [file: string, event: Event]
}>()
type FileOperationInput = ReturnType<typeof FileOperation.parse>

const directory = ref('')
const entries = shallowRef<PrinterFile[]>([])
const status = shallowRef<FilesState>({ kind: 'idle' })
const folder = ref('')
const destination = ref('')
const selected = ref('')
const query = ref('')
const visible = computed(() => visibleEntries(entries.value, query.value))
watch(visible, (items) => {
  if (selected.value && !items.some((item) => item.name === selected.value))
    selected.value = ''
})
const selectedFile = computed(() =>
  entries.value.find((entry) => entry.name === selected.value),
)
const downloadTooLarge = computed(
  () => (selectedFile.value?.size ?? 0) > MAX_PRINTER_DOWNLOAD_BYTES,
)
const isU1 = computed(() => isU1Model(props.model))
const previewUnavailable = computed(() => {
  if (!selectedFile.value) return ''
  if (!/\.(gcode|gco|g)$/i.test(selectedFile.value.name))
    return 'A prévia aceita arquivos G-code de texto (.gcode, .gco ou .g).'
  if (downloadTooLarge.value)
    return `A prévia aceita arquivos de até ${MAX_PRINTER_DOWNLOAD_BYTES / 1024} KiB.`
  return ''
})
type Preview =
  | { kind: 'idle' | 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; geometry: U1TopView; tools: readonly number[] }
const preview = shallowRef<Preview>({ kind: 'idle' })
let previewSession: ReturnType<typeof createFilesSession> | undefined
const previewLoading = computed(() => preview.value.kind === 'loading')
const fileGroup = useId()
const library = shallowRef<{ settings: { storageMode: StorageMode } }>()
const libraryAgent = computed(() =>
  library.value?.settings.storageMode === 'connector'
    ? props.agentId
    : undefined,
)
const libraryAvailable = computed(
  () =>
    props.canSave &&
    !!library.value &&
    (library.value.settings.storageMode === 'server' || !!libraryAgent.value),
)
watch(
  () => [props.farmId, props.canSave] as const,
  async ([farmId, canSave], _, onCleanup) => {
    library.value = undefined
    if (!farmId || !canSave) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    try {
      const settings = await $fetch<NonNullable<typeof library.value>>(
        `/api/farms/${encodeURIComponent(farmId)}/library/settings`,
        { signal: controller.signal, retry: 0, timeout: 10_000 },
      )
      if (!controller.signal.aborted) library.value = settings
    } catch {
      // Saving is available only when the library settings can be read.
    }
  },
  { immediate: true },
)

const busy = computed(() =>
  ['loading', 'preparing', 'uploading', 'starting'].includes(status.value.kind),
)
const fileActionBusy = computed(() => busy.value || previewLoading.value)
const session = createFilesSession({
  connect: (signal) => props.connect(signal),
  available: () => props.enabled,
  changed: (value) => {
    status.value = value
  },
  files: (value) => {
    entries.value = value
  },
})
function browse(path: string) {
  if (!props.enabled || busy.value) return
  directory.value = path
  selected.value = ''
  query.value = ''
  entries.value = []
  void session.list(props.printerKey, path)
}
function mutate(input: unknown, event: Event) {
  if (!props.enabled || !props.canEdit || fileActionBusy.value) return
  const args = FileOperation.safeParse(input)
  if (args.success) emit('file-op', args.data, event)
  else
    status.value = {
      kind: 'error',
      message: 'Informe um caminho válido dentro de Arquivos.',
    }
}
function download(save: boolean) {
  if (
    !selected.value ||
    downloadTooLarge.value ||
    fileActionBusy.value ||
    !props.enabled ||
    (save && !libraryAvailable.value)
  )
    return
  const farmId = props.farmId
  const agentId = libraryAgent.value
  void session.download(props.printerKey, selected.value, async (file) => {
    if (save) {
      if (
        props.farmId !== farmId ||
        !libraryAvailable.value ||
        validateLibraryUpload(file)
      )
        throw Error('Library unavailable')
      await uploadFile(
        {
          farmId,
          file,
          title: '',
          notes: '',
          tags: [],
          ...(agentId ? { agentId } : {}),
        },
        () => {},
      )
      return 'Arquivo salvo na biblioteca.'
    }
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  })
}
function resetPreview() {
  const previous = previewSession
  previewSession = undefined
  previous?.cancel()
  preview.value = { kind: 'idle' }
}
async function loadPreview() {
  const file = selectedFile.value
  if (
    !file ||
    !isU1.value ||
    !props.enabled ||
    fileActionBusy.value ||
    previewUnavailable.value
  )
    return

  const request = createFilesSession({
    connect: (signal) => props.connect(signal),
    available: () => props.enabled,
    files: () => {},
    changed: (state) => {
      if (previewSession === request && state.kind === 'error')
        preview.value = {
          kind: 'error',
          message: 'Não foi possível obter o arquivo pela conexão direta.',
        }
    },
  })
  previewSession = request
  preview.value = { kind: 'loading' }
  try {
    await request.download(props.printerKey, file.name, async (received) => {
      const bytes = await received.arrayBuffer()
      if (previewSession !== request) return
      if (bytes.byteLength > MAX_PRINTER_DOWNLOAD_BYTES) {
        preview.value = {
          kind: 'error',
          message: 'O arquivo excede o limite da prévia.',
        }
        return
      }
      let text = ''
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      } catch {
        // An unreadable UTF-8 file is handled by the same G-code check below.
      }
      const lines = text.split(/\r\n|\r|\n/).map((line) => line.trimStart())
      if (
        /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) ||
        !lines.some((line) => /^[GMT]\d+(?:\s|;|$)/.test(line))
      ) {
        preview.value = {
          kind: 'error',
          message: 'O arquivo não contém G-code de texto válido.',
        }
        return
      }
      const result = u1TopView(lines)
      if (result.kind !== 'preview') {
        preview.value = {
          kind: 'error',
          message:
            result.kind === 'empty'
              ? 'O G-code não contém camadas com trajetórias que a prévia possa mostrar.'
              : result.reason === 'limit-exceeded'
                ? 'O G-code excede os limites de processamento da prévia.'
                : 'O G-code contém dados inválidos para a prévia.',
        }
        return
      }
      const slicer = readU1SlicerTools(lines, {})
      preview.value =
        slicer.kind === 'ok'
          ? {
              kind: 'ready',
              geometry: result.preview,
              tools: slicer.metadata.usedTools,
            }
          : {
              kind: 'error',
              message: 'O G-code excede os limites de processamento da prévia.',
            }
    })
  } finally {
    if (previewSession === request) previewSession = undefined
  }
}
function upload(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  if (file && props.canPrint) void session.upload(props.printerKey, file)
  input.value = ''
}
watch(
  [() => props.farmId, () => props.agentId, () => props.printerKey],
  () => {
    resetPreview()
    session.cancel()
    directory.value = ''
    entries.value = []
    selected.value = ''
    query.value = ''
    status.value = { kind: 'idle' }
  },
  { flush: 'sync' },
)
watch([selectedFile, isU1, () => props.enabled], resetPreview, {
  flush: 'sync',
})
watch(
  () => props.enabled,
  (enabled) => {
    if (!enabled) session.cancel()
  },
)
onBeforeUnmount(() => {
  resetPreview()
  session.cancel()
})
</script>

<template>
  <section aria-label="Arquivos da impressora">
    <h2>Arquivos da impressora</h2>
    <p v-if="!enabled">Disponível com conexão direta e autorização.</p>
    <p>{{ directory || 'Pasta principal' }}</p>
    <button
      type="button"
      :disabled="!enabled || busy"
      @click="browse(directory)"
    >
      Atualizar arquivos
    </button>
    <button
      v-if="directory"
      type="button"
      :disabled="!enabled || busy"
      @click="browse(directory.split('/').slice(0, -1).join('/'))"
    >
      Voltar uma pasta
    </button>
    <label>
      Filtrar arquivos
      <input v-model="query" type="search" :disabled="!enabled || busy" />
    </label>
    <p v-if="query && entries.length && !visible.length" role="status">
      Nenhum arquivo corresponde ao filtro.
    </p>
    <ul class="file-list" :aria-busy="status.kind === 'loading'">
      <li v-for="entry in visible" :key="entry.name">
        <button
          v-if="entry.directory"
          type="button"
          :disabled="!enabled || busy"
          @click="browse(entry.name)"
        >
          Abrir {{ entry.name.split('/').at(-1) }}
        </button>
        <template v-else>
          <label>
            <input
              v-model="selected"
              type="radio"
              :name="fileGroup"
              :value="entry.name"
              :disabled="!enabled || busy"
            />
            {{ entry.name.split('/').at(-1) }} ({{ entry.size }} bytes)
          </label>
          <img
            v-if="entry.thumbnail"
            :src="'data:image/png;base64,' + entry.thumbnail"
            alt=""
            width="80"
          />
          <span v-if="entry.estimatedTime !== undefined">
            · {{ Math.ceil(entry.estimatedTime / 60) }} min estimados</span
          >
        </template>
      </li>
    </ul>
    <p>
      <button
        type="button"
        :disabled="!enabled || fileActionBusy || !selected || downloadTooLarge"
        @click="download(false)"
      >
        Baixar arquivo
      </button>
      <button
        v-if="libraryAvailable"
        type="button"
        :disabled="!enabled || fileActionBusy || !selected || downloadTooLarge"
        @click="download(true)"
      >
        Salvar na biblioteca
      </button>
      <button
        v-if="isU1"
        type="button"
        :disabled="
          !enabled || fileActionBusy || !selectedFile || !!previewUnavailable
        "
        @click="loadPreview"
      >
        Prévia do G-code
      </button>
    </p>
    <template v-if="isU1">
      <p role="status">
        {{
          previewUnavailable ||
          (preview.kind === 'loading'
            ? 'Carregando prévia…'
            : preview.kind === 'error'
              ? preview.message
              : preview.kind === 'ready'
                ? 'Prévia carregada.'
                : '')
        }}
      </p>
      <U1FilePreview
        v-if="preview.kind === 'ready'"
        :geometry="preview.geometry"
        :tools="preview.tools"
      />
    </template>
    <p v-if="downloadTooLarge">
      O arquivo excede o limite de {{ MAX_PRINTER_DOWNLOAD_BYTES / 1024 }} KiB
      para baixar ou salvar na biblioteca.
    </p>
    <fieldset :disabled="!canEdit || !enabled || fileActionBusy">
      <legend>Organizar arquivos</legend>
      <label
        >Nome da nova pasta <input v-model="folder" maxlength="255"
      /></label>
      <button
        type="button"
        @click="
          mutate(
            {
              op: 'mkdir',
              path: [directory, folder].filter(Boolean).join('/'),
            },
            $event,
          )
        "
        :disabled="!folder"
      >
        Criar pasta
      </button>
      <label
        >Novo caminho do arquivo <input v-model="destination" maxlength="255"
      /></label>
      <button
        type="button"
        :disabled="!selected || !destination"
        @click="mutate({ op: 'move', path: selected, to: destination }, $event)"
      >
        Mover arquivo
      </button>
      <button
        type="button"
        :disabled="!selected"
        @click="mutate({ op: 'delete', path: selected }, $event)"
      >
        Excluir arquivo
      </button>
    </fieldset>
    <fieldset :disabled="!canPrint || !enabled || fileActionBusy">
      <legend>Impressão</legend>
      <label v-if="!directory"
        >Enviar arquivo
        <input type="file" accept=".gcode,.gco,.g,.3mf" @change="upload"
      /></label>
      <button
        type="button"
        :disabled="!selectedFile || !printableEntry(selectedFile)"
        @click="emit('print', selected, $event)"
      >
        Iniciar impressão
      </button>
    </fieldset>
    <p role="status">
      {{
        'message' in status
          ? status.message
          : busy
            ? 'Operação em andamento…'
            : ''
      }}
    </p>
  </section>
</template>

<style scoped>
.file-list {
  overflow-wrap: anywhere;
}
</style>
