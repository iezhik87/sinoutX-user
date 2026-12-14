import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { calendarApi } from '@/api/client'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useAuthStore } from '@/stores/authStore'
import { browserTimeZone } from '@/lib/planning'

// Notifications are requested by a user gesture in Calendar, never on mount.
export function useTaskReminders() {
  const workspaceId = useWorkspaceStore(s => s.currentWorkspaceId)
  const userId = useAuthStore(s => s.user?.id)
  const { data } = useQuery({
    queryKey: ['calendar-agenda', 'reminders', workspaceId, userId],
    queryFn: () => calendarApi.agenda({ workspaceId: workspaceId!, from: new Date(Date.now() - 300000).toISOString(), to: new Date().toISOString(), timeZone: browserTimeZone() }),
    enabled: !!workspaceId && !!userId && 'Notification' in window,
    refetchInterval: 60000, staleTime: 55000,
  })
  useEffect(() => {
    if (!data || !userId || !workspaceId || !('Notification' in window) || Notification.permission !== 'granted') return
    const storageKey = `sinoutx:shown-reminders:${userId}:${workspaceId}`
    let shown: string[] = []
    try { shown = JSON.parse(localStorage.getItem(storageKey) ?? '[]'); if (!Array.isArray(shown)) shown = [] } catch { /* storage unavailable */ }
    for (const item of data.items) {
      if (item.kind !== 'reminder' || shown.includes(item.id)) continue
      const age = Date.now() - Date.parse(item.startAt)
      if (age < 0 || age > 300000) continue
      const notification = new Notification(`Напоминание: ${item.title}`, { body: item.project.name, tag: item.id, icon: '/icons/icon-192x192.png' })
      notification.onclick = () => { window.focus(); window.location.assign(`/projects/${item.projectId}/calendar`) }
      shown.push(item.id)
    }
    try { localStorage.setItem(storageKey, JSON.stringify(shown.slice(-500))) } catch { /* private browsing */ }
  }, [data, userId, workspaceId])
}
