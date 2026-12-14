import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { BrainCircuit, Loader2, Trash2 } from 'lucide-react'
import { pageApi } from '@/api/client'
import { Header } from '@/components/layout/Header'
import { BlockEditor } from '@/components/editor/BlockEditor'
import { useLanguageStore } from '@/stores/languageStore'
import { useT } from '@/i18n'

const EMPTY_DOC = { type: 'doc', content: [] }

export function ProjectMemoryPage() {
  const { projectId } = useParams<{ projectId: string }>()
  return projectId ? <MemoryDocument key={projectId} projectId={projectId}/> : null
}

function MemoryDocument({ projectId }: { projectId: string }) {
  const t = useT()
  const language = useLanguageStore(s => s.language)
  const qc = useQueryClient()
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editingRef = useRef(false)
  const version = useRef<string>()
  const revision = useRef(0)
  const [draft, setDraft] = useState<Record<string, unknown>>()
  const warning = language === 'en' ? 'Could not save. Copy your edits and reload the page to see the latest version.'
    : language === 'be' ? 'Не ўдалося захаваць. Скапіруйце праўкі і абнавіце старонку.'
    : 'Не удалось сохранить. Скопируйте правки и обновите страницу, чтобы увидеть последнюю версию.'
  const lastStampRef = useRef<string | null>(null)
  const [editorKey, setEditorKey] = useState(0)

  const { data: page, isLoading, isError } = useQuery({
    queryKey: ['memory-page', projectId],
    queryFn: () => pageApi.getMemoryPage(projectId!),
    enabled: !!projectId,
    // Don't refetch on focus — that would reset the editor and silently drop
    // manual edits. External updates (e.g. the Telegram assistant) arrive via
    // the realtime WS, which invalidates this query; the effect below remounts
    // the editor with the new content unless the user is actively editing.
    refetchOnWindowFocus: false,
    staleTime: Infinity,
  })

  useEffect(() => {
    if (!page || editingRef.current) return
    if (lastStampRef.current && lastStampRef.current !== page.updatedAt) setEditorKey(k => k+1)
    lastStampRef.current = page.updatedAt ?? null
    version.current = page.updatedAt
  }, [page])

  const saveMutation = useMutation({
    scope: { id: 'memory-' + projectId },
    mutationFn: async ({ content }: { content: Record<string, unknown>; seq: number }) => {
      const saved = await pageApi.update(page!.id, { content, expectedUpdatedAt: version.current })
      version.current = saved.updatedAt
      return saved
    },
    onSuccess: (saved, {seq, content}) => {
      if (seq !== revision.current) return
      editingRef.current = false
      lastStampRef.current = saved.updatedAt ?? null
      setDraft(undefined)
      qc.setQueryData(['memory-page', projectId], saved)
      if (content === EMPTY_DOC) setEditorKey(k => k+1)
      void qc.invalidateQueries({ queryKey: ['dashboard-stats'] })
    },
  })

  const scheduleAutosave = useCallback((content: Record<string, unknown>) => {
    editingRef.current = true
    setDraft(content)
    const seq = ++revision.current
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => saveMutation.mutate({content,seq}), 900)
  }, [saveMutation.mutate])

  return (
    <div className="flex flex-col h-full">
      <Header
        actions={
          <div className="flex items-center gap-3 text-xs text-slate-500">
            {page && (
              <button
                onClick={() => { if (confirm(t.projectMemory.clearConfirm)) {
                  if (saveTimer.current) clearTimeout(saveTimer.current)
                  saveMutation.mutate({content: EMPTY_DOC,seq: ++revision.current})
                } }}
                disabled={saveMutation.isPending}
                className="flex items-center gap-1.5 text-slate-500 hover:text-red-400 transition-colors"
                title={t.projectMemory.clear}
              >
                {saveMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                {t.projectMemory.clear}
              </button>
            )}
            <BrainCircuit size={14} />
            <span>{t.projectMemory.badge}</span>
            {saveMutation.isPending && <Loader2 size={12} className="animate-spin" />}
          </div>
        }
      />

      {isError && <p role="alert" className="p-4">{language === 'en' ? 'Memory unavailable' : 'Память недоступна'}</p>}
      {saveMutation.isError && <p role="alert" className="text-amber-500 p-3 text-sm">{warning}</p>}
      {isLoading && (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 size={24} className="animate-spin text-slate-500" />
        </div>
      )}

      {page && (
        <div className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-6 py-8">
            <div className="flex items-center gap-3 mb-6">
              <BrainCircuit size={28} className="text-primary-400" />
              <h1 className="text-2xl font-bold text-slate-100">{t.projectMemory.title}</h1>
            </div>
            <p className="text-sm text-slate-500 mb-6">
              {t.projectMemory.description}
            </p>
            <BlockEditor
              key={editorKey}
              content={draft ?? page.content}
              editable
              onChange={scheduleAutosave}
            />
          </div>
        </div>
      )}
    </div>
  )
}
