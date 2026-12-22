import { ArrowLeft, Boxes, BrainCircuit, ChevronRight } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useT } from '@/i18n'
import { useLanguageStore } from '@/stores/languageStore'

function useSections() {
  const language = useLanguageStore(s => s.language)
  const label = (ru: string, en: string, be: string) => language === 'en' ? en : language === 'be' ? be : ru
  return {
    memory: {
      icon: BrainCircuit,
      title: label('Память агента', 'Agent memory', 'Памяць агента'),
      hint: label('Проверить и исправить записи агента', 'Review and edit saved memories', 'Праверыць і выправіць запісы агента'),
    },
    modules: {
      icon: Boxes,
      title: label('Расширения', 'Extensions', 'Пашырэнні'),
      hint: label('Установить расширения и управлять ими', 'Install and manage extensions', 'Усталяваць пашырэнні і кіраваць імі'),
    },
  }
}

export function WorkspaceSettingsLinks() {
  const sections = useSections()
  return <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 overflow-hidden">
    {Object.entries(sections).map(([path, {icon: Icon, title, hint}]) => (
      <Link key={path} to={'/' + path} className="flex items-center gap-3 p-3 hover:bg-surface-800">
        <Icon size={18} className="text-primary-400 shrink-0"/>
        <div>
          <div className="text-sm font-medium text-slate-200">{title}</div>
          <div className="text-xs text-slate-500 mt-1">{hint}</div>
        </div>
        <ChevronRight size={15} className="ml-auto shrink-0"/>
      </Link>
    ))}
  </div>
}

export function SettingsSectionTitle({section}: {section: 'memory' | 'modules'}) {
  const t = useT()
  const sections = useSections()
  return <div className="flex items-center gap-2">
    <Link to="/settings" title={t.settings.title} aria-label={t.settings.title} className="flex items-center gap-2 text-primary-400">
      <ArrowLeft size={16}/><span className="hidden sm:inline">{t.settings.title}</span>
    </Link>
    <h1 className="truncate">{sections[section].title}</h1>
  </div>
}
