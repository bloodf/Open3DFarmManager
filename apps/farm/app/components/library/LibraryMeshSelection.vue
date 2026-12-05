<script setup lang="ts">
// Read-only original-geometry inspector; nothing here applies, saves,
// prints or applies changes. Face analysis requires an explicit action.
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  onDeactivated,
  ref,
  shallowRef,
  useId,
  watch,
} from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { listenForAuthInvalidation } from '../../utils/auth-invalidation.ts'
import {
  createFaceAnalysisController,
  createFaceAnalysisFetch,
  type FaceAnalysisState,
} from '../../utils/library-face-analysis-response.ts'
import LibraryFaceAnalysis from './LibraryFaceAnalysis.vue'
import Button from '../ui/Button.vue'
import ErrorState from '../ui/ErrorState.vue'
import Field from '../ui/Field.vue'
import LibraryMeshFaceList from './LibraryMeshFaceList.vue'
import LibraryMeshProjection from './LibraryMeshProjection.vue'
import {
  FACE_PAGE_SIZE,
  createMeshPreviewFetch,
  createMeshSelectionController,
  faceCard,
  faceKey,
  facePage,
  hasProjectedArea,
  instanceLabel,
  matchesFaceKey,
  pickFaces,
  projectTriangle,
  projectionViewBox,
  triangleCount,
  type MeshContext,
  type MeshPreviewFetch,
  type MeshSelectionState,
  type MeshView,
  type Point2,
} from '../../utils/library-mesh-selection.ts'

const props = defineProps<{
  /** Exact farm, item, version, digest and plate; null closes the inspector. */
  context: MeshContext | null
  /** False for G-code, resin, Connector-only or unsupported project files. */
  fileSupported: boolean
  /** Injected only by harnesses; the page uses the app fetch. */
  fetcher?: MeshPreviewFetch
}>()

const titleId = useId()
const listHeadingId = useId()
const listHeading = ref<HTMLElement | null>(null)
const state = shallowRef<MeshSelectionState>({
  status: 'idle',
  generation: 0,
  context: null,
})
const view = ref<MeshView>('top')
const exploring = ref(false)
const page = ref(1)
const candidates = shallowRef<readonly number[] | null>(null)
const pointNotice = ref('')

const analysisState = shallowRef<FaceAnalysisState>({ status: 'idle' })
let accountEpoch = 0
const analysis = createFaceAnalysisController({
  fetcher: createFaceAnalysisFetch((url, init) => $fetch.raw(url, init)),
  changed: () => {
    analysisState.value = analysis.state()
  },
})
const controller = createMeshSelectionController({
  profile: 'library-mesh-selection-v2',
  fetcher:
    props.fetcher ??
    createMeshPreviewFetch((url, init) =>
      $fetch.raw(url, {
        ...init,
        retry: 0,
        responseType: 'stream',
        ignoreResponseError: true,
      }),
    ),
  changed: () => {
    state.value = controller.state()
    analysis.setTarget(state.value, String(accountEpoch))
  },
})

watch(
  () => (props.fileSupported ? props.context : null),
  (context) => controller.setContext(context),
  { immediate: true, deep: true, flush: 'sync' },
)
// A new generation drops every view-local choice tied to the old geometry.
watch(
  () => state.value.generation,
  () => {
    candidates.value = null
    pointNotice.value = ''
    page.value = 1
  },
  { flush: 'sync' },
)
let stopAuth: (() => void) | undefined
const clearAnalysis = () => analysis.cancel()
onMounted(() => {
  stopAuth = listenForAuthInvalidation(() => {
    accountEpoch++
    analysis.setTarget(null, String(accountEpoch))
    controller.setContext(null)
  })
  window.addEventListener('pagehide', clearAnalysis)
  window.addEventListener('blur', clearAnalysis)
})
onDeactivated(clearAnalysis)
onBeforeRouteLeave(clearAnalysis)
onBeforeUnmount(() => {
  stopAuth?.()
  window.removeEventListener('pagehide', clearAnalysis)
  window.removeEventListener('blur', clearAnalysis)
  analysis.dispose()
  controller.dispose()
})

const ready = computed(() =>
  state.value.status === 'ready' ? state.value : null,
)
const loading = computed(() => state.value.status === 'loading')
const selectedIndex = computed(
  () => ready.value?.selection?.triangleIndex ?? null,
)
const selectedKey = computed(() =>
  ready.value && selectedIndex.value !== null
    ? faceKey(ready.value, selectedIndex.value)
    : null,
)
const selectedCard = computed(() =>
  ready.value && selectedIndex.value !== null
    ? faceCard(ready.value.mesh, ready.value.instance, selectedIndex.value)
    : null,
)
const instances = computed(() =>
  ready.value
    ? ready.value.mesh.instances.map((_, index) =>
        instanceLabel(ready.value!.mesh, index),
      )
    : [],
)
const projection = computed(() => {
  const r = ready.value
  if (!r) return null
  const total = triangleCount(r.mesh, r.instance)
  const triangles = []
  for (let index = 0; index < total; index++)
    triangles.push({
      key: faceKey(r, index)!,
      index,
      points: projectTriangle(r.mesh, r.instance, index, view.value),
      label: `Face ${index + 1}`,
    })
  return {
    triangles,
    viewBox: projectionViewBox(r.mesh, r.instance, view.value),
  }
})
const listing = computed(() => {
  const r = ready.value
  if (!r || (!exploring.value && !candidates.value)) return null
  const current = facePage(
    r.mesh,
    r.instance,
    page.value,
    candidates.value ?? undefined,
  )
  return {
    ...current,
    rows: current.cards.map((card) => ({
      selectionKey: faceKey(r, card.triangleIndex)!,
      triangleIndex: card.triangleIndex,
      label: card.label,
      description: card.description,
    })),
  }
})
const status = computed(() => {
  const parts: string[] = []
  if (listing.value && listing.value.total > 0) {
    const first = (listing.value.page - 1) * FACE_PAGE_SIZE + 1
    const last = first + listing.value.rows.length - 1
    parts.push(`Faces ${first} a ${last} de ${listing.value.total}.`)
  }
  if (selectedCard.value) parts.push(`${selectedCard.value.label} selecionada.`)
  return parts.join(' ')
})

const views: readonly { id: MeshView; label: string }[] = [
  { id: 'top', label: 'Vista superior' },
  { id: 'front', label: 'Vista frontal' },
  { id: 'side', label: 'Vista lateral' },
]

function choose(triangle: number, key: string) {
  // Reject DOM events rendered for an older generation or another identity.
  if (!matchesFaceKey(controller.state(), key, triangle)) return
  controller.selectTriangle(triangle)
}

function chooseInstance(event: Event) {
  controller.selectInstance(Number((event.target as HTMLSelectElement).value))
}

function setView(next: MeshView) {
  controller.setView(next)
  pointer = null
  view.value = next
  candidates.value = null
  pointNotice.value = ''
}

// Pointer activations are resolved by point-in-triangle picking, never by
// SVG paint order; keyboard activations name one triangle explicitly.
let pointer: {
  x: number
  y: number
  svg: SVGSVGElement
  generation: number
} | null = null
function capturePointer(event: MouseEvent) {
  const svg = (event.target as Element | null)?.closest?.('svg')
  pointer =
    event.detail > 0 && svg instanceof SVGSVGElement
      ? {
          x: event.clientX,
          y: event.clientY,
          svg,
          generation: state.value.generation,
        }
      : null
}
function resolvePointer() {
  const taken = pointer
  pointer = null
  const r = ready.value
  if (
    !taken ||
    !r ||
    taken.generation !== r.generation ||
    !taken.svg.isConnected
  )
    return
  const matrix = taken.svg.getScreenCTM()
  if (!matrix) return
  const at = new DOMPoint(taken.x, taken.y).matrixTransform(matrix.inverse())
  const point: Point2 = [at.x, at.y]
  const hits = pickFaces(r.mesh, r.instance, view.value, point)
  if (hits.length === 0) {
    candidates.value = null
    pointNotice.value = 'Nenhuma face neste ponto.'
  } else if (hits.length === 1) {
    candidates.value = null
    pointNotice.value = ''
    controller.selectTriangle(hits[0]!)
  } else {
    page.value = 1
    candidates.value = hits
    pointNotice.value = 'Há superfícies sobrepostas. Escolha uma face abaixo.'
  }
}
function onProjectionSelect(selection: { key: string; index: number }) {
  const r = ready.value
  if (!r || !matchesFaceKey(r, selection.key, selection.index)) {
    if (pointer) pointer.generation = -1
    return
  }
  if (pointer) return
  if (!hasProjectedArea(r.mesh, r.instance, selection.index, view.value)) {
    pointNotice.value =
      'Esta face não tem área nesta vista. Use outra vista ou a lista de faces.'
    return
  }
  pointNotice.value = ''
  controller.selectTriangle(selection.index)
}

function onListChoose(selection: {
  selectionKey: string
  triangleIndex: number
}) {
  choose(selection.triangleIndex, selection.selectionKey)
}
async function onPageChange(next: number) {
  page.value = next
  await nextTick()
  listHeading.value?.focus()
}
function toggleExplore() {
  exploring.value = !exploring.value
  candidates.value = null
  page.value = 1
}
</script>

<template>
  <section
    class="mesh-inspector"
    :aria-labelledby="titleId"
    :aria-busy="loading"
  >
    <h3 :id="titleId">Inspecionar geometria</h3>
    <p class="note">Geometria original do arquivo. Nada será alterado.</p>

    <p v-if="!fileSupported" role="status" class="note">
      A inspeção de geometria não está disponível para este arquivo.
    </p>
    <template v-else-if="context">
      <div class="actions">
        <Button v-if="!loading" class="ops-primary" @click="controller.load()">
          {{ ready ? 'Recarregar geometria' : 'Carregar geometria' }}
        </Button>
        <Button v-else @click="controller.cancel()">
          Cancelar carregamento
        </Button>
      </div>
      <p v-if="loading" role="status">Carregando geometria…</p>

      <ErrorState
        v-if="state.status === 'refused'"
        :level="3"
        title="Geometria indisponível"
        :description="state.message"
      />

      <template v-if="ready">
        <LibraryFaceAnalysis
          :selection-label="selectedCard?.label ?? null"
          :state="analysisState"
          @analyze="analysis.analyze()"
          @cancel="analysis.cancel()"
        />
        <Field label="Objeto na placa">
          <template #default="{ control }">
            <select
              v-bind="control"
              :value="String(ready.instance)"
              @change="chooseInstance"
            >
              <option
                v-for="(label, index) in instances"
                :key="index"
                :value="String(index)"
              >
                {{ label }}
              </option>
            </select>
          </template>
        </Field>

        <div class="views" role="group" aria-label="Vista da projeção">
          <Button
            v-for="option in views"
            :key="option.id"
            :aria-pressed="view === option.id"
            @click="setView(option.id)"
          >
            {{ option.label }}
          </Button>
        </div>
        <p class="note">
          Projeção em arame, sem ocultação nem sombreamento. Não indica
          colisões, folgas nem se a impressão vai dar certo.
        </p>

        <div
          v-if="projection"
          class="projection"
          @click.capture="capturePointer"
          @click="resolvePointer"
        >
          <LibraryMeshProjection
            :key="ready.generation"
            :triangles="projection.triangles"
            :view-box="projection.viewBox"
            :selected-key="selectedKey"
            :can-select="true"
            :disabled-reason="null"
            @select="onProjectionSelect"
          />
        </div>
        <p v-if="pointNotice" role="status" class="note">{{ pointNotice }}</p>

        <div class="actions">
          <Button :aria-expanded="exploring" @click="toggleExplore">
            Explorar faces
          </Button>
        </div>

        <template v-if="listing">
          <h4 :id="listHeadingId" ref="listHeading" tabindex="-1">
            {{
              candidates ? 'Faces sobrepostas neste ponto' : 'Faces do objeto'
            }}
          </h4>
          <LibraryMeshFaceList
            :rows="listing.rows"
            :current-selection="selectedKey"
            :page="listing.page"
            :has-next-page="listing.hasNextPage"
            :can-select="true"
            @choose="onListChoose"
            @pagechange="onPageChange"
          />
        </template>

        <section
          v-if="selectedCard"
          class="readout"
          aria-label="Face selecionada"
        >
          <h4>{{ selectedCard.label }} selecionada</h4>
          <p>{{ instances[ready.instance] }}</p>
          <p>{{ selectedCard.description }}</p>
          <p class="note">
            O centro é uma descrição geométrica do triângulo, não uma análise.
          </p>
        </section>

        <p class="visually-hidden" role="status" aria-live="polite">
          {{ status }}
        </p>
      </template>
    </template>
  </section>
</template>

<style scoped>
.mesh-inspector {
  display: grid;
  gap: var(--space-3);
  min-width: 0;
  overflow-wrap: anywhere;
}
.note {
  color: var(--text-muted);
}
.actions,
.views {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.views [aria-pressed='true'] {
  border-width: 2px;
}
.projection {
  min-width: 0;
}
.readout {
  padding: var(--space-3);
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}
h4:focus-visible {
  outline: var(--focus-ring);
  outline-offset: var(--focus-offset);
}
.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
@media (max-width: 40rem) {
  .actions,
  .views {
    flex-direction: column;
  }
}
</style>
