export function AuroraDay({ day }: { day: number }) {
  return (
    <svg className="aurora-day" viewBox="0 0 460 265" aria-hidden="true">
      <defs>
        <linearGradient id="sx-edge"><stop stopColor="#ff9c87"/><stop offset=".39" stopColor="#ffc2f6"/><stop offset=".7" stopColor="#b9afff"/><stop offset="1" stopColor="#70cdff"/></linearGradient>
        <linearGradient id="sx-crystal" x2=".85" y2="1">
          <stop stopColor="#f8b7ff" stopOpacity=".72"/><stop offset=".42" stopColor="#a876ff" stopOpacity=".48"/>
          <stop offset=".8" stopColor="#5e64ec" stopOpacity=".48"/><stop offset="1" stopColor="#9be5ff" stopOpacity=".73"/>
        </linearGradient>
        <linearGradient id="sx-ember"><stop stopColor="#ff6695"/><stop offset=".35" stopColor="#ff914c"/><stop offset=".54" stopColor="#ffdf98"/><stop offset=".8" stopColor="#ff727b"/><stop offset="1" stopColor="#df56ee"/></linearGradient>
        <filter id="sx-light" x="-60%" y="-100%" width="220%" height="300%"><feGaussianBlur stdDeviation="11"/></filter>
        <filter id="sx-soft" x="-60%" y="-100%" width="220%" height="300%"><feGaussianBlur stdDeviation="3"/></filter>
        <path id="sx-plate" d="M111 87 Q95 78 111 69 L211 16 Q230 6 249 16 L349 69 Q365 78 349 87 L249 141 Q230 151 211 141Z"/>
        <path id="sx-rim" d="M103 78 Q103 83 111 87 L211 141 Q230 151 249 141 L349 87 Q357 83 357 78 V89 Q357 95 349 99 L249 153 Q230 163 211 153 L111 99 Q103 95 103 89Z"/>
        <path id="sx-glyph" d="M185 66V49Q185 42 192 42H268Q275 42 275 49V107Q275 114 268 114H192Q185 114 185 107Z M185 61H275 M205 35V49 M255 35V49"/>
      </defs>
      <g fill="none" stroke="url(#sx-edge)" opacity=".35">
        <path d="M13 169L106 119M347 122l93 50M45 208l89-48M328 159l92 50M63 61l71 38M325 94l85-45"/>
        <use href="#sx-plate" transform="translate(-115 -13) scale(1.5)" strokeDasharray="2 5"/>
      </g>
      <g transform="translate(0 79)">
        <use href="#sx-plate" fill="#ff7156" filter="url(#sx-light)" y="9"/>
        <use href="#sx-rim" fill="url(#sx-ember)" filter="url(#sx-light)"/>
        <use href="#sx-rim" fill="url(#sx-ember)"/>
        <use href="#sx-plate" fill="#312044" stroke="#ffbcaa"/>
      </g>
      {[59,31,0].map((y,i) => <g className={'aurora-layer level-' + i} key={y} transform={'translate(0 '+y+')'}>
        <use href="#sx-rim" fill={i===2?'#56378c':'#241850'} stroke="url(#sx-edge)" strokeWidth=".8"/>
        <use href="#sx-plate" fill="#191745" opacity=".73"/>
        <use href="#sx-plate" fill="url(#sx-crystal)" stroke="url(#sx-edge)" strokeWidth="1.6"/>
        <use href="#sx-rim" fill="url(#sx-crystal)" opacity=".7"/>
        {[0,1,2].map(j=><circle key={j} cx={133+j*9} cy={105+j*4.8} r="1.6" fill="#ffe3d5"/>)}
      </g>)}
      <g className="aurora-layer level-2" transform="translate(230 78) scale(1 .64) rotate(-30) translate(-230 -78)" fill="none" strokeLinecap="round" strokeLinejoin="round">
        <use href="#sx-glyph" stroke="#e69aff" strokeWidth="8" filter="url(#sx-soft)"/>
        <use href="#sx-glyph" stroke="#fff2ff" strokeWidth="4"/>
        <text x="230" y="103" fontSize="46" textAnchor="middle" fontWeight="700" fill="#fff4fa">{day}</text>
      </g>
      {[[67,141],[383,64],[374,183],[90,91],[320,30],[155,209]].map(([x,y],i)=>
        <g key={x} fill={i%2?'#aa91ff':'#ff976e'}>
          <circle cx={x} cy={y} r="6" filter="url(#sx-soft)"/><circle cx={x} cy={y} r="2.6" fill="white"/>
        </g>)}
    </svg>
  )
}
