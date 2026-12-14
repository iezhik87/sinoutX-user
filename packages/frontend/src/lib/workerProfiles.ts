import type { BenchmarkTask } from './modelBenchmarks'
import { emptyModelFilters, type ModelFilters } from './modelFilters'

export const WORKER_FIELDS = ['codeResearch', 'codeCoding', 'codeDocuments', 'codeOperations', 'codeReview'] as const
export type WorkerField = typeof WORKER_FIELDS[number]
/** Selection guides, not new benchmark scores or runtime routing rules. */
export const WORKER_PROFILES: Record<WorkerField, { primary: BenchmarkTask; related: BenchmarkTask[]; indirect: boolean }> = {
  codeResearch: { primary: 'research', related: ['browser', 'reasoning'], indirect: false },
  codeCoding: { primary: 'coding', related: ['agentic', 'reasoning'], indirect: false },
  codeDocuments: { primary: 'dataAnalysis', related: ['reasoning'], indirect: true },
  codeOperations: { primary: 'agentic', related: ['coding', 'reasoning'], indirect: true },
  codeReview: { primary: 'reasoning', related: ['coding', 'agentic'], indirect: true },
}
export const workerNames = (language: string) => language === 'en' ? ['Research', 'Coding', 'Documents', 'Commands and installation', 'Review'] : language === 'be' ? ['Пошук', 'Код', 'Дакументы', 'Каманды і ўсталяванне', 'Праверка'] : ['Поиск', 'Код', 'Документы', 'Команды и установка', 'Проверка']
export function workerFilters(slot: WorkerField): ModelFilters {
  return { ...emptyModelFilters(), tags: ['tools'], benchmarkTask: WORKER_PROFILES[slot].primary }
}
