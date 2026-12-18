import { SnoopCatFace } from "../../components/shared/SnoopCatFace";

/** 气球只在阅读时漂浮，导出使用相同的静止帧。 */
export default function Balloon() {
  return <svg className="rs-flight" viewBox="0 0 344 338" fill="none" aria-hidden="true">
    <g className="rs-airship" stroke="#53334a" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
      <g transform="translate(10 1) rotate(7 185 145)">
        <path d="M110 151L137 254M232 151L211 259M151 183L161 243M191 183L193 256" stroke="#674150" strokeWidth="3"/>
        <path d="M136 190C126 171 72 146 72 95C72 46 112 12 171 12S270 46 270 95C270 144 223 166 206 190Z" fill="#ff7962" />
        <path d="M167 13C117 19 88 84 117 138L147 188H161C131 105 146 44 167 13ZM174 13C222 17 258 82 227 138L197 188H181C211 105 197 44 174 13Z" stroke="none" fill="#fff0bc" />
        <path d="M171 14C188 10 226 105 199 176L220 163C247 137 266 90 251 53C276 81 275 129 232 162L206 191H136L123 173Q172 183 171 14Z" stroke="none" fill="#881b50" opacity=".12"/>
        <path d="M125 176Q172 182 217 176L206 193Q170 199 136 193Z" fill="#744865"/>
        <path d="M97 67Q101 53 117 43M94 80L93 85" stroke="#fff6ce" strokeWidth="6"/>
        <path d="M74 111Q102 147 131 116Q168 161 208 116Q243 147 268 111" stroke="#a24e55" strokeWidth="2"/>
        {[[84,123],[130,120],[171,140],[209,120],[251,128]].map(([x,y]) => <circle key={x} cx={x} cy={y} r="6" fill="#ffce6b" strokeWidth="2"/>)}
        <g className="rs-scarf"><path d="M163 246C100 257 99 209 38 236L58 241L46 259C96 231 105 292 164 264Z" fill="#ef6655"/><path d="M72 229L77 247M83 229L89 249" stroke="#ffda85" strokeWidth="5"/></g>
        <path d="M121 251Q124 217 184 222Q216 233 217 266H123Z" fill="#ffebbf"/>
        <g transform="translate(169 216) rotate(-14) scale(.54)"><SnoopCatFace outline="#523346" outlineWidth={6.4}/>
          <g stroke="#613341" strokeWidth="5"><path d="M-79 25l-23-3m21 15-20 5m184-17 20-4M82 38l20 4" /></g>
        </g>
        <path d="M119 250Q172 258 224 250L210 300Q202 312 139 306Q129 306 127 294Z" fill="#c87848"/>
        <path d="M120 260L129 293L157 307L179 259Z" fill="#f4ab61" stroke="none"/>
        <path d="M138 267L144 301M202 269L196 302M129 285L216 285" stroke="#88485a" strokeWidth="2" opacity=".68"/>
        <path d="M115 249Q169 254 227 249L224 264Q175 270 117 263Z" fill="#ffbf69"/>
        <path d="M131 249C132 234 154 237 154 250Q154 267 141 264Q127 263 131 249ZM197 248Q196 237 208 237C219 238 221 248 217 256C212 267 194 265 197 248Z" fill="#ffefcf"/>
        <path d="M142 263V257M208 263V257" strokeWidth="2"/>
        <path d="M175 272L180 280L189 282L182 289L183 298L175 294L167 298L168 289L161 282L170 280Z" fill="#fff2ad" strokeWidth="2"/>
      </g>
    </g>
  </svg>;
}
