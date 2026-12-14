import { useT } from '@/i18n/useT'
import { useLanguageStore } from '@/stores/languageStore'
import { WORKER_PROFILES, type WorkerField } from '@/lib/workerProfiles'
import { taskBenchmark, type BenchmarkedModel } from '@/lib/modelBenchmarks'

export function WorkerBenchmarkHint({ slot, model }: { slot: WorkerField; model?: BenchmarkedModel }) {
  const c = useT().admin.catalog, { language } = useLanguageStore(), profile = WORKER_PROFILES[slot]
  const text = language === 'en' ? { main: 'Main benchmark', extra: 'Also consider', proxy: 'Indirect evidence: this benchmark does not directly test this specialty. Validate on your own tasks.', empty: 'No benchmark data', neutral: 'A guide for model selection; it does not switch the assigned model.' }
    : language === 'be' ? { main: 'Асноўны рэйтынг', extra: 'Дадаткова', proxy: 'Ускосная ацэнка: гэты бенчмарк не правярае спецыяльнасць наўпрост. Праверце на сваіх задачах.', empty: 'Няма дадзеных рэйтынгу', neutral: 'Арыенцір для выбару мадэлі; прызначаная мадэль не пераключаецца.' }
      : { main: 'Основной рейтинг', extra: 'Дополнительно', proxy: 'Косвенная оценка: этот бенчмарк не проверяет специальность напрямую. Нужна проверка на своих задачах.', empty: 'Нет данных рейтинга', neutral: 'Ориентир для выбора модели; назначенная модель не переключается.' }
  return <div className="space-y-1 text-[11px] text-slate-500" data-worker-benchmark={slot}>
    {model?.benchmark && <p><a className="text-primary-400 underline" href={model.benchmark.source} target="_blank" rel="noreferrer">LiveBench</a> · {c.benchmarkRelease}: {model.benchmark.release}</p>}
    <p>{text.main}: <strong className="text-slate-400">{c.benchmarkTasks[profile.primary]}</strong>. {text.extra}: {profile.related.map(t => c.benchmarkTasks[t]).join(', ')}.</p>
    {model && <p>{[profile.primary, ...profile.related].map(task => {
      const result = taskBenchmark(model, task)
      return `${c.benchmarkTasks[task]}: ${result ? result.score.toFixed(2) + ' / 100' : '—'}`
    }).join(' · ')}{!model.benchmark && ` · ${text.empty}`}</p>}
    {model?.benchmark?.stale && <p>{c.benchmarkStale}</p>}
    <p>{profile.indirect ? text.proxy : text.neutral}</p>
  </div>
}
