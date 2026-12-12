import { useMemo, useRef, useState } from 'react'
import { ComposableMap, Geographies, Geography, Marker, ZoomableGroup } from 'react-simple-maps'
import { geoCentroid, geoEqualEarth } from 'd3-geo'
import {
  PlusIcon,
  MinusIcon,
  ArrowPathIcon,
  ArrowDownTrayIcon,
} from '@heroicons/react/24/outline'
import type { CountryFrequencyItem } from '@/types'

// Path to locally bundled TopoJSON world atlas dataset
const GEO_URL = '/world-110m.json'

// Mapping from ISO 3166-1 numeric 3-digit IDs to ISO 3166-1 alpha-3 string codes
const NUMERIC_TO_ISO3: Record<string, string> = {
  '004': 'AFG', '008': 'ALB', '012': 'DZA', '020': 'AND', '024': 'AGO', '028': 'ATG', '031': 'AZE', '032': 'ARG', '036': 'AUS', '040': 'AUT',
  '044': 'BHS', '048': 'BHR', '050': 'BGD', '051': 'ARM', '052': 'BRB', '056': 'BEL', '064': 'BTN', '068': 'BOL', '070': 'BIH', '072': 'BWA',
  '076': 'BRA', '084': 'BLZ', '090': 'SLB', '096': 'BRN', '100': 'BGR', '104': 'MMR', '108': 'BDI', '112': 'BLR', '116': 'KHM', '120': 'CMR',
  '124': 'CAN', '132': 'CPV', '140': 'CAF', '144': 'LKA', '148': 'TCD', '152': 'CHL', '156': 'CHN', '170': 'COL', '174': 'COM', '178': 'COG',
  '180': 'COD', '188': 'CRI', '191': 'HRV', '192': 'CUB', '196': 'CYP', '203': 'CZE', '204': 'BEN', '208': 'DNK', '212': 'DMA', '214': 'DOM',
  '218': 'ECU', '222': 'SLV', '226': 'GNQ', '231': 'ETH', '232': 'ERI', '233': 'EST', '242': 'FJI', '246': 'FIN', '250': 'FRA', '262': 'DJI',
  '266': 'GAB', '268': 'GEO', '270': 'GMB', '275': 'PSE', '276': 'DEU', '288': 'GHA', '292': 'GIB', '300': 'GRC', '304': 'GRL', '308': 'GRD',
  '320': 'GTM', '324': 'GIN', '328': 'GYA', '332': 'HTI', '340': 'HND', '344': 'HKG', '348': 'HUN', '352': 'ISL', '356': 'IND', '360': 'IDN',
  '364': 'IRN', '368': 'IRQ', '372': 'IRL', '376': 'ISR', '380': 'ITA', '384': 'CIV', '388': 'JAM', '392': 'JPN', '398': 'KAZ', '400': 'JOR',
  '404': 'KEN', '408': 'PRK', '410': 'KOR', '414': 'KWT', '417': 'KGZ', '418': 'LAO', '422': 'LBN', '426': 'LSO', '428': 'LVA', '430': 'LBR',
  '434': 'LBY', '438': 'LIE', '440': 'LTU', '442': 'LUX', '446': 'MAC', '450': 'MDG', '454': 'MWI', '458': 'MYS', '462': 'MDV', '466': 'MLI',
  '470': 'MLT', '478': 'MRT', '480': 'MUS', '484': 'MEX', '492': 'MCO', '496': 'MNG', '498': 'MDA', '499': 'MNE', '504': 'MAR', '508': 'MOZ',
  '512': 'OMN', '516': 'NAM', '520': 'NRU', '524': 'NPL', '528': 'NLD', '548': 'VUT', '554': 'NZL', '558': 'NIC', '562': 'NER', '566': 'NGA',
  '578': 'NOR', '586': 'PAK', '591': 'PAN', '598': 'PNG', '600': 'PRY', '604': 'PER', '608': 'PHL', '616': 'POL', '620': 'PRT', '624': 'GNB',
  '626': 'TLS', '634': 'QAT', '642': 'ROU', '646': 'RWA', '682': 'SAU', '686': 'SEN', '688': 'SRB', '694': 'SLE', '702': 'SGP', '703': 'SVK',
  '704': 'VNM', '705': 'SVN', '706': 'SOM', '710': 'ZAF', '716': 'ZWE', '724': 'ESP', '728': 'SSD', '729': 'SDN', '740': 'SUR', '752': 'SWE',
  '756': 'CHE', '760': 'SYR', '762': 'TJK', '764': 'THA', '768': 'TGO', '780': 'TTO', '784': 'ARE', '788': 'TUN', '792': 'TUR', '795': 'TKM',
  '800': 'UGA', '804': 'UKR', '818': 'EGY', '826': 'GBR', '834': 'TZA', '840': 'USA', '858': 'URY', '860': 'UZB', '862': 'VEN', '887': 'YEM',
  '894': 'ZMB', '158': 'TWN', '643': 'RUS',
}

// Fallback lookup dictionary mapping normalized display names to ISO-3 alpha-3 codes
const NAME_TO_ISO3: Record<string, string> = {
  'united states': 'USA',
  'united states of america': 'USA',
  'usa': 'USA',
  'us': 'USA',
  'india': 'IND',
  'united kingdom': 'GBR',
  'uk': 'GBR',
  'great britain': 'GBR',
  'china': 'CHN',
  "people's republic of china": 'CHN',
  'prc': 'CHN',
  'germany': 'DEU',
  'france': 'FRA',
  'japan': 'JPN',
  'canada': 'CAN',
  'australia': 'AUS',
  'brazil': 'BRA',
  'south korea': 'KOR',
  'korea': 'KOR',
  'republic of korea': 'KOR',
  'spain': 'ESP',
  'italy': 'ITA',
  'netherlands': 'NLD',
  'switzerland': 'CHE',
  'sweden': 'SWE',
  'singapore': 'SGP',
  'saudi arabia': 'SAU',
  'south africa': 'ZAF',
  'iran': 'IRN',
  'turkey': 'TUR',
  'israel': 'ISR',
  'egypt': 'EGY',
  'mexico': 'MEX',
  'russia': 'RUS',
  'russian federation': 'RUS',
  'belgium': 'BEL',
  'poland': 'POL',
  'norway': 'NOR',
  'denmark': 'DNK',
  'finland': 'FIN',
  'austria': 'AUT',
  'greece': 'GRC',
  'portugal': 'PRT',
  'ireland': 'IRL',
  'new zealand': 'NZL',
  'pakistan': 'PAK',
  'bangladesh': 'BGD',
  'indonesia': 'IDN',
  'malaysia': 'MYS',
  'thailand': 'THA',
  'vietnam': 'VNM',
  'philippines': 'PHL',
  'taiwan': 'TWN',
  'argentina': 'ARG',
  'chile': 'CHL',
  'colombia': 'COL',
  'nigeria': 'NGA',
  'kenya': 'KEN',
  'united arab emirates': 'ARE',
  'uae': 'ARE',
  'qatar': 'QAT',
  'jordan': 'JOR',
}

// Single-hue reddish monochrome stops: dim pale rose (#FEE2E2) -> deep crimson (#991B1B)
const RED_RAMP_STOPS: Array<{ t: number; rgb: [number, number, number] }> = [
  { t: 0.0, rgb: [254, 226, 226] },  // #FEE2E2 (dim pale rose)
  { t: 0.33, rgb: [252, 165, 165] }, // #FCA5A5 (soft coral red)
  { t: 0.66, rgb: [239, 68, 68] },   // #EF4444 (vibrant red)
  { t: 1.0, rgb: [153, 27, 27] },    // #991B1B (deep strong crimson)
]

function interpolateRedHex(t: number): string {
  const clamped = Math.max(0, Math.min(1, t))
  for (let i = 0; i < RED_RAMP_STOPS.length - 1; i++) {
    const a = RED_RAMP_STOPS[i]
    const b = RED_RAMP_STOPS[i + 1]
    if (clamped >= a.t && clamped <= b.t) {
      const localT = (clamped - a.t) / (b.t - a.t)
      const r = Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * localT)
      const g = Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * localT)
      const bl = Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * localT)
      return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`
    }
  }
  return '#991b1b'
}

function formatMapCountryName(rawName: string): string {
  const lower = rawName.trim().toLowerCase()
  if (lower === 'united states' || lower === 'united states of america') return 'USA'
  if (lower === 'united kingdom') return 'UK'
  if (lower === 'republic of korea') return 'South Korea'
  if (lower === 'russian federation') return 'Russia'
  return rawName.trim()
}

function ringShoelaceArea(ring: number[][]): number {
  let area = 0
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1])
  }
  return Math.abs(area / 2)
}

function getMainLandmassCentroid(geo: any): [number, number] | null {
  try {
    const geom = geo?.geometry
    if (!geom) return null
    if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates) && geom.coordinates.length > 0) {
      let bestPoly = geom.coordinates[0]
      let bestArea = -1
      for (const poly of geom.coordinates) {
        if (Array.isArray(poly) && Array.isArray(poly[0])) {
          const area = ringShoelaceArea(poly[0])
          if (area > bestArea) {
            bestArea = area
            bestPoly = poly
          }
        }
      }
      const c = geoCentroid({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: bestPoly },
      } as any)
      if (Number.isFinite(c[0]) && Number.isFinite(c[1])) return c
    }
    const c = geoCentroid(geo)
    if (Number.isFinite(c[0]) && Number.isFinite(c[1])) return c
  } catch {
    /* ignore */
  }
  return null
}

const MAP_PROJECTION = geoEqualEarth().scale(155).translate([400, 300])

interface WorldMapProps {
  countries: CountryFrequencyItem[]
  totalPapers: number
  selectedCountry?: string | null
  onSelectCountry?: (countryName: string) => void
}

interface HoverState {
  countryName: string
  paperCount: number
  percentage: number
  x: number
  y: number
}

export function WorldMap({
  countries,
  totalPapers,
  selectedCountry,
  onSelectCountry,
}: WorldMapProps) {
  const mapSvgContainerRef = useRef<HTMLDivElement | null>(null)
  const [hoverState, setHoverState] = useState<HoverState | null>(null)
  const [exportingPng, setExportingPng] = useState(false)
  const [position, setPosition] = useState<{ coordinates: [number, number]; zoom: number }>({
    coordinates: [0, 10],
    zoom: 1,
  })

  const handleZoomIn = () => {
    setPosition((pos) => ({ ...pos, zoom: Math.min(pos.zoom * 1.4, 5) }))
  }
  const handleZoomOut = () => {
    setPosition((pos) => ({ ...pos, zoom: Math.max(pos.zoom / 1.4, 1) }))
  }
  const handleResetZoom = () => {
    setPosition({ coordinates: [0, 10], zoom: 1 })
  }

  // Memoize ISO-3 indexed country stats, sorted active list, and unmapped entries
  const {
    isoDataMap,
    activeCountriesSorted,
    minFrequency,
    maxFrequency,
    unmappedCountries,
  } = useMemo(() => {
    const isoMap: Record<string, CountryFrequencyItem> = {}
    const unmapped: CountryFrequencyItem[] = []
    let minFreq = Infinity
    let maxFreq = 1

    countries.forEach((item) => {
      let iso = item.iso_a3?.toUpperCase()
      if (!iso) {
        const normName = item.country.trim().toLowerCase()
        iso = NAME_TO_ISO3[normName]
      }

      if (iso) {
        isoMap[iso] = item
        if (item.frequency > 0 && item.frequency < minFreq) {
          minFreq = item.frequency
        }
        if (item.frequency > maxFreq) {
          maxFreq = item.frequency
        }
      } else {
        unmapped.push(item)
      }
    })

    const sortedActive = [...countries]
      .filter((c) => c.frequency > 0)
      .sort((a, b) => b.frequency - a.frequency)

    return {
      isoDataMap: isoMap,
      activeCountriesSorted: sortedActive,
      minFrequency: Number.isFinite(minFreq) ? minFreq : 1,
      maxFrequency: maxFreq,
      unmappedCountries: unmapped,
    }
  }, [countries])

  const getReddishColorForFrequency = (freq: number) => {
    const sqrtMin = Math.sqrt(minFrequency)
    const sqrtMax = Math.sqrt(maxFrequency)
    const t = sqrtMax > sqrtMin ? (Math.sqrt(freq) - sqrtMin) / (sqrtMax - sqrtMin) : 1
    return interpolateRedHex(t)
  }

  // Ash-grey (#CBD5E1) for 0 publications, single-hue reddish scale for active countries
  const getGeographyFill = (iso3Code: string | null, isSelected: boolean) => {
    if (!iso3Code || !isoDataMap[iso3Code] || isoDataMap[iso3Code].frequency === 0) {
      return isSelected ? '#fca5a5' : '#cbd5e1' // Ash grey for None (0)
    }
    if (isSelected) return '#7f1d1d' // Deepest crimson selection within reddish family
    return getReddishColorForFrequency(isoDataMap[iso3Code].frequency)
  }

  // Exact numeric thresholds for legend labels
  const legendRanges = useMemo(() => {
    if (!activeCountriesSorted.length) {
      return { low: '1', medium: '—', high: '—' }
    }
    const sqrtMin = Math.sqrt(minFrequency)
    const sqrtMax = Math.sqrt(maxFrequency)
    const valAt = (t: number) => Math.max(1, Math.round(Math.pow(sqrtMin + t * (sqrtMax - sqrtMin), 2)))
    const lowMax = valAt(0.33)
    const medMax = valAt(0.66)
    return {
      low: minFrequency === lowMax ? `${minFrequency}` : `${minFrequency.toLocaleString()}–${lowMax.toLocaleString()}`,
      medium: `${(lowMax + 1).toLocaleString()}–${medMax.toLocaleString()}`,
      high: `${(medMax + 1).toLocaleString()}–${maxFrequency.toLocaleString()}`,
    }
  }, [activeCountriesSorted.length, minFrequency, maxFrequency])

  // Composite PNG Export: Map (with names & counts) + Color Scale Legend + Publication Volume Side List
  const handleDownloadPng = async () => {
    const svgEl = mapSvgContainerRef.current?.querySelector('svg')
    if (!svgEl) return

    setExportingPng(true)
    try {
      const cloned = svgEl.cloneNode(true) as SVGSVGElement
      const vb = svgEl.viewBox?.baseVal
      const svgW = vb && vb.width ? vb.width : 800
      const svgH = vb && vb.height ? vb.height : 600
      cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      cloned.setAttribute('width', String(svgW))
      cloned.setAttribute('height', String(svgH))

      const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
      bgRect.setAttribute('width', '100%')
      bgRect.setAttribute('height', '100%')
      bgRect.setAttribute('fill', '#ffffff')
      cloned.insertBefore(bgRect, cloned.firstChild)

      const svgMarkup = new XMLSerializer().serializeToString(cloned)
      const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' })
      const svgUrl = URL.createObjectURL(svgBlob)

      const img = new Image()
      img.onload = () => {
        try {
          const W = 1600
          const H = 820
          const dpr = 2
          const canvas = document.createElement('canvas')
          canvas.width = W * dpr
          canvas.height = H * dpr
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            URL.revokeObjectURL(svgUrl)
            setExportingPng(false)
            return
          }

          ctx.scale(dpr, dpr)
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, W, H)

          // 1. Top Header Banner
          ctx.fillStyle = '#991b1b'
          ctx.beginPath()
          ctx.arc(36, 34, 5, 0, Math.PI * 2)
          ctx.fill()

          ctx.fillStyle = '#0f172a'
          ctx.font = 'bold 22px Inter, system-ui, sans-serif'
          ctx.fillText('Geographic Research Publication Map', 52, 41)

          ctx.fillStyle = '#64748b'
          ctx.font = '500 13px Inter, system-ui, sans-serif'
          ctx.fillText(
            `${totalPapers.toLocaleString()} total papers  •  ${activeCountriesSorted.length} active countries`,
            52,
            62
          )

          ctx.strokeStyle = '#e2e8f0'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(24, 78)
          ctx.lineTo(W - 24, 78)
          ctx.stroke()

          // 2. Left Section (~70% width): World Map SVG + Color Scale Legend
          const mapAreaX = 24
          const mapAreaY = 90
          const mapAreaW = 1070
          const mapAreaH = 620

          const scale = Math.min(mapAreaW / svgW, mapAreaH / svgH)
          const drawW = svgW * scale
          const drawH = svgH * scale
          const drawX = mapAreaX + (mapAreaW - drawW) / 2
          const drawY = mapAreaY + (mapAreaH - drawH) / 2
          ctx.drawImage(img, drawX, drawY, drawW, drawH)

          // Color Scale Legend bar below the map
          const legY = 724
          const legH = 68
          ctx.fillStyle = '#f8fafc'
          ctx.strokeStyle = '#e2e8f0'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.roundRect(mapAreaX, legY, mapAreaW, legH, 12)
          ctx.fill()
          ctx.stroke()

          ctx.fillStyle = '#0f172a'
          ctx.font = 'bold 13px Inter, system-ui, sans-serif'
          ctx.fillText('Publication Volume Scale:', mapAreaX + 18, legY + 39)

          const legendItems = [
            { label: 'None (0)', color: '#cbd5e1', border: '#94a3b8' },
            { label: `Low (${legendRanges.low})`, color: '#fee2e2', border: '#fecaca' },
            { label: 'Med-Low', color: '#fca5a5', border: '#f87171' },
            { label: `Medium (${legendRanges.medium})`, color: '#ef4444', border: '#dc2626' },
            { label: `High (${legendRanges.high})`, color: '#991b1b', border: '#7f1d1d' },
          ]

          let lx = mapAreaX + 205
          for (const item of legendItems) {
            ctx.fillStyle = item.color
            ctx.strokeStyle = item.border
            ctx.lineWidth = 1
            ctx.beginPath()
            ctx.roundRect(lx, legY + 26, 16, 16, 4)
            ctx.fill()
            ctx.stroke()

            ctx.fillStyle = '#334155'
            ctx.font = '600 12px Inter, system-ui, sans-serif'
            ctx.fillText(item.label, lx + 23, legY + 39)
            lx += ctx.measureText(item.label).width + 44
          }

          // Vertical divider between Map and Publication Volume Side List
          ctx.strokeStyle = '#e2e8f0'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(1114, 90)
          ctx.lineTo(1114, H - 28)
          ctx.stroke()

          // 3. Right Section (~30% width): Publication Volume Side List
          const sideX = 1134
          const sideW = W - sideX - 24

          ctx.fillStyle = '#0f172a'
          ctx.font = 'bold 16px Inter, system-ui, sans-serif'
          ctx.fillText('Publication Volume', sideX, 114)

          ctx.fillStyle = '#991b1b'
          ctx.font = 'bold 12px Inter, system-ui, sans-serif'
          const badgeText = `${activeCountriesSorted.length} countries`
          const badgeW = ctx.measureText(badgeText).width
          ctx.fillText(badgeText, sideX + sideW - badgeW, 114)

          const maxRows = 20
          const topList = activeCountriesSorted.slice(0, maxRows)
          let rowY = 134
          const rowH = 31

          topList.forEach((item, idx) => {
            const rankStr = `#${idx + 1}`
            const countStr = item.frequency.toLocaleString()
            const barRatio = Math.max(0.03, item.frequency / maxFrequency)
            const barColor = getReddishColorForFrequency(item.frequency)

            ctx.fillStyle = '#64748b'
            ctx.font = '600 11px Inter, system-ui, sans-serif'
            ctx.fillText(rankStr, sideX, rowY + 12)

            ctx.fillStyle = '#0f172a'
            ctx.font = '600 12px Inter, system-ui, sans-serif'
            let cName = formatMapCountryName(item.country)
            if (cName.length > 22) cName = cName.slice(0, 21) + '…'
            ctx.fillText(cName, sideX + 28, rowY + 12)

            ctx.fillStyle = '#7f1d1d'
            ctx.font = 'bold 12px Inter, system-ui, sans-serif'
            const cw = ctx.measureText(countStr).width
            ctx.fillText(countStr, sideX + sideW - cw, rowY + 12)

            // Progress bar track & reddish bar
            const barY = rowY + 18
            ctx.fillStyle = '#f1f5f9'
            ctx.beginPath()
            ctx.roundRect(sideX + 28, barY, sideW - 28, 6, 3)
            ctx.fill()

            ctx.fillStyle = barColor
            ctx.beginPath()
            ctx.roundRect(sideX + 28, barY, Math.max(4, (sideW - 28) * barRatio), 6, 3)
            ctx.fill()

            rowY += rowH
          })

          if (activeCountriesSorted.length > maxRows) {
            ctx.fillStyle = '#64748b'
            ctx.font = '500 11px Inter, system-ui, sans-serif'
            ctx.fillText(
              `+ ${activeCountriesSorted.length - maxRows} more countries`,
              sideX,
              rowY + 14
            )
          }

          canvas.toBlob((pngBlob) => {
            URL.revokeObjectURL(svgUrl)
            if (!pngBlob) {
              setExportingPng(false)
              return
            }
            const pngUrl = URL.createObjectURL(pngBlob)
            const a = document.createElement('a')
            a.href = pngUrl
            a.download = 'geographic_publication_map.png'
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
            setTimeout(() => URL.revokeObjectURL(pngUrl), 1000)
            setExportingPng(false)
          }, 'image/png')
        } catch {
          URL.revokeObjectURL(svgUrl)
          setExportingPng(false)
        }
      }
      img.onerror = () => {
        URL.revokeObjectURL(svgUrl)
        setExportingPng(false)
      }
      img.src = svgUrl
    } catch {
      setExportingPng(false)
    }
  }

  return (
    <div
      style={{ backgroundColor: '#ffffff' }}
      className="relative w-full rounded-2xl border border-gray-200 bg-white p-6 text-slate-900 shadow-sm"
    >
      {/* Card Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-4 gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-[#991b1b]" />
            Geographic Research Publication Map
          </h3>
          <p className="text-xs text-slate-500">
            Real TopoJSON geographic boundaries shaded by API publication volume ({totalPapers.toLocaleString()} papers)
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleDownloadPng()}
          disabled={exportingPng}
          className="flex items-center gap-1.5 rounded-xl border border-[#fecaca] bg-[#fee2e2]/60 hover:bg-[#fee2e2] px-3.5 py-2 text-xs font-semibold text-[#991b1b] transition disabled:opacity-60"
          title="Download combined World Map, Color Scale, and Publication Volume PNG"
        >
          <ArrowDownTrayIcon className="h-4 w-4" />
          {exportingPng ? 'Exporting PNG…' : 'Download PNG'}
        </button>
      </div>

      {/* Main Two-Part Layout: Map + Legend (Left ~70%) & Publication Volume Side Panel (Right ~30%) */}
      <div className="flex flex-col lg:flex-row gap-5 items-stretch">
        {/* Left: World Map SVG + Color Scale Legend */}
        <div className="w-full lg:w-[70%] flex flex-col gap-3 min-w-0">
          <div
            ref={mapSvgContainerRef}
            style={{ backgroundColor: '#ffffff' }}
            className="relative w-full overflow-hidden rounded-2xl bg-white p-2 border border-gray-200"
          >
            <ComposableMap
              projection="geoEqualEarth"
              projectionConfig={{ scale: 155 }}
              style={{ backgroundColor: '#ffffff' }}
              className="w-full h-auto max-h-[500px] bg-white"
            >
              <ZoomableGroup
                center={position.coordinates}
                zoom={position.zoom}
                minZoom={1}
                maxZoom={5}
                onMoveEnd={(pos) =>
                  setPosition((prev) => ({
                    coordinates: pos.coordinates ?? prev.coordinates,
                    zoom: pos.zoom ?? prev.zoom,
                  }))
                }
              >
                <Geographies geography={GEO_URL}>
                  {({ geographies }) => {
                    const labelCandidates: Array<{
                      key: string
                      coordinates: [number, number]
                      px: number
                      py: number
                      count: number
                      nameText: string
                      countText: string
                    }> = []

                    const renderedGeos = geographies.map((geo) => {
                      const numId = String(geo.id).padStart(3, '0')
                      const geoIso3 =
                        NUMERIC_TO_ISO3[numId] ||
                        NAME_TO_ISO3[String(geo.properties?.name || '').toLowerCase()]
                      const geoName = geo.properties?.name || 'Unknown'

                      const dataItem = geoIso3 ? isoDataMap[geoIso3] : undefined
                      const paperCount = dataItem ? dataItem.frequency : 0
                      const pct = dataItem
                        ? dataItem.percentage
                        : totalPapers > 0
                        ? parseFloat(((paperCount / totalPapers) * 100).toFixed(2))
                        : 0

                      const isSelected = Boolean(
                        selectedCountry &&
                          (selectedCountry.toLowerCase() === geoName.toLowerCase() ||
                            (dataItem &&
                              dataItem.country.toLowerCase() === selectedCountry.toLowerCase()))
                      )

                      const fillColor = getGeographyFill(geoIso3 || null, isSelected)

                      if (paperCount > 0) {
                        const centroid = getMainLandmassCentroid(geo)
                        if (centroid) {
                          const projected = MAP_PROJECTION(centroid)
                          if (
                            projected &&
                            Number.isFinite(projected[0]) &&
                            Number.isFinite(projected[1])
                          ) {
                            labelCandidates.push({
                              key: `${geo.rsmKey}-label`,
                              coordinates: centroid,
                              px: projected[0],
                              py: projected[1],
                              count: paperCount,
                              nameText: formatMapCountryName(dataItem?.country || geoName),
                              countText: paperCount.toLocaleString(),
                            })
                          }
                        }
                      }

                      return (
                        <Geography
                          key={geo.rsmKey}
                          geography={geo}
                          fill={fillColor}
                          stroke={isSelected ? '#0f172a' : '#94a3b8'}
                          strokeWidth={isSelected ? 1.6 / position.zoom : 0.5 / position.zoom}
                          style={{
                            default: { outline: 'none', transition: 'fill 300ms ease' },
                            hover: {
                              fill: paperCount > 0 ? '#b91c1c' : '#94a3b8',
                              stroke: '#0f172a',
                              strokeWidth: 1.3 / position.zoom,
                              outline: 'none',
                              cursor: 'pointer',
                            },
                            pressed: { fill: '#991b1b', outline: 'none' },
                          } as any}
                          onMouseEnter={(e) => {
                            const rect = (e.target as SVGPathElement).getBoundingClientRect()
                            setHoverState({
                              countryName: dataItem?.country || geoName,
                              paperCount,
                              percentage: pct,
                              x: rect.left + rect.width / 2,
                              y: rect.top - 8,
                            })
                          }}
                          onMouseLeave={() => setHoverState(null)}
                          onClick={() => {
                            const targetName = dataItem?.country || geoName
                            if (onSelectCountry) onSelectCountry(targetName)
                          }}
                        />
                      )
                    })

                    // Two-line screen-space bounding-box collision filter sorted by frequency descending
                    const placedBoxes: Array<{ x1: number; y1: number; x2: number; y2: number }> = []
                    const zoomScale = Math.pow(position.zoom, 0.75)
                    const nameFontSize = 8.5 / zoomScale
                    const countFontSize = 8 / zoomScale
                    const haloWidth = 3 / zoomScale

                    const visibleMarkers = labelCandidates
                      .sort((a, b) => b.count - a.count)
                      .filter((cand) => {
                        const sx = cand.px * position.zoom
                        const sy = cand.py * position.zoom
                        const maxChars = Math.max(cand.nameText.length, cand.countText.length)
                        const halfW = maxChars * 2.7 + 6
                        const halfH = 10.5
                        const box = {
                          x1: sx - halfW,
                          y1: sy - halfH,
                          x2: sx + halfW,
                          y2: sy + halfH,
                        }
                        const overlaps = placedBoxes.some(
                          (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
                        )
                        if (!overlaps) {
                          placedBoxes.push(box)
                          return true
                        }
                        return false
                      })

                    return (
                      <>
                        {renderedGeos}
                        {visibleMarkers.map((m) => (
                          <Marker key={m.key} coordinates={m.coordinates}>
                            <g style={{ pointerEvents: 'none', userSelect: 'none' }}>
                              <text
                                textAnchor="middle"
                                y={-4.2 / zoomScale}
                                fill="#0f172a"
                                fontSize={nameFontSize}
                                fontWeight={700}
                                style={{
                                  paintOrder: 'stroke',
                                  stroke: '#ffffff',
                                  strokeWidth: haloWidth,
                                  strokeLinejoin: 'round',
                                }}
                              >
                                {m.nameText}
                              </text>
                              <text
                                textAnchor="middle"
                                y={5.2 / zoomScale}
                                fill="#7f1d1d"
                                fontSize={countFontSize}
                                fontWeight={700}
                                style={{
                                  paintOrder: 'stroke',
                                  stroke: '#ffffff',
                                  strokeWidth: haloWidth,
                                  strokeLinejoin: 'round',
                                }}
                              >
                                {m.countText}
                              </text>
                            </g>
                          </Marker>
                        ))}
                      </>
                    )
                  }}
                </Geographies>
              </ZoomableGroup>
            </ComposableMap>

            {/* Map Zoom Controls */}
            <div className="absolute bottom-3 right-3 flex flex-col gap-1 rounded-xl border border-gray-200 bg-white/95 p-1 shadow-md backdrop-blur-sm">
              <button
                type="button"
                onClick={handleZoomIn}
                title="Zoom in"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
              >
                <PlusIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleZoomOut}
                title="Zoom out"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
              >
                <MinusIcon className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={handleResetZoom}
                title="Reset map view"
                className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
              >
                <ArrowPathIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Horizontal Single-Hue Reddish Color Scale Legend directly beneath the map */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700 bg-slate-50 px-4 py-2.5 rounded-xl border border-gray-200">
            <span className="font-semibold text-slate-800">Publication Volume Scale:</span>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-1.5">
                <span className="w-3.5 h-3.5 rounded bg-[#cbd5e1] border border-[#94a3b8]" title="None (0)" />
                <span className="text-[11px] text-slate-600">None (0)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3.5 h-3.5 rounded bg-[#fee2e2] border border-[#fecaca]" title="Low" />
                <span className="text-[11px] text-slate-600">Low ({legendRanges.low})</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3.5 h-3.5 rounded bg-[#ef4444]" title="Medium" />
                <span className="text-[11px] text-slate-600">Medium ({legendRanges.medium})</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3.5 h-3.5 rounded bg-[#991b1b]" title="High" />
                <span className="text-[11px] font-semibold text-slate-800">High ({legendRanges.high})</span>
              </div>
            </div>
          </div>
        </div>

        {/* Right: Publication Volume Side Panel */}
        <div className="w-full lg:w-[30%] flex flex-col rounded-2xl border border-gray-200 bg-slate-50/70 p-4">
          <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-gray-200">
            <h4 className="text-sm font-bold text-slate-900">Publication Volume</h4>
            <span className="rounded-full bg-[#fee2e2] px-2.5 py-0.5 text-[11px] font-bold text-[#991b1b]">
              {activeCountriesSorted.length} countries
            </span>
          </div>

          {activeCountriesSorted.length > 0 ? (
            <div className="flex-1 max-h-[460px] overflow-y-auto pr-1 space-y-2">
              {activeCountriesSorted.map((item, idx) => {
                const isSelected = Boolean(
                  selectedCountry &&
                    selectedCountry.toLowerCase() === item.country.toLowerCase()
                )
                const ratioPct = Math.max(4, (item.frequency / maxFrequency) * 100)
                const barColor = getReddishColorForFrequency(item.frequency)

                return (
                  <button
                    key={item.country}
                    type="button"
                    onClick={() => {
                      if (onSelectCountry) {
                        onSelectCountry(isSelected ? '' : item.country)
                      }
                    }}
                    className={`w-full text-left rounded-xl border p-2.5 transition ${
                      isSelected
                        ? 'border-[#991b1b] bg-[#fee2e2]/60 shadow-2xs'
                        : 'border-gray-200 bg-white hover:border-[#fca5a5]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] font-bold text-slate-400 tabular-nums shrink-0">
                          #{idx + 1}
                        </span>
                        <span className="font-semibold text-slate-900 truncate">
                          {item.country}
                        </span>
                      </div>
                      <span className="shrink-0 font-bold text-[#7f1d1d] tabular-nums">
                        {item.frequency.toLocaleString()}{' '}
                        <span className="text-[10px] font-medium text-slate-500">
                          ({item.percentage}%)
                        </span>
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{ width: `${ratioPct}%`, backgroundColor: barColor }}
                      />
                    </div>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center py-12 text-center text-xs text-slate-500">
              No active country publication data.
            </div>
          )}
        </div>
      </div>

      {/* Floating Hover Tooltip */}
      {hoverState && (
        <div
          className="fixed z-50 pointer-events-none transform -translate-x-1/2 -translate-y-full px-3.5 py-2.5 bg-white/95 border border-gray-200 text-slate-800 rounded-xl shadow-xl backdrop-blur-md text-xs space-y-1 min-w-[150px]"
          style={{ left: hoverState.x, top: hoverState.y }}
        >
          <div className="font-bold text-[#991b1b] border-b border-gray-200 pb-1">
            {hoverState.countryName}
          </div>
          <div className="space-y-0.5 pt-1">
            <div className="flex justify-between gap-3 text-slate-600">
              <span>Papers:</span>
              <span className="font-bold text-slate-900">{hoverState.paperCount.toLocaleString()}</span>
            </div>
            <div className="flex justify-between gap-3 text-slate-600">
              <span>Share:</span>
              <span className="font-bold text-[#b91c1c]">{hoverState.percentage}%</span>
            </div>
          </div>
        </div>
      )}

      {/* Unmapped Geographic Regions Section */}
      {unmappedCountries.length > 0 && (
        <div className="mt-4 p-4 rounded-xl bg-slate-50 border border-gray-200">
          <h4 className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-[#ef4444]" />
            Other Detected Geographic Regions ({unmappedCountries.length})
          </h4>
          <div className="flex flex-wrap gap-2">
            {unmappedCountries.map((item) => (
              <span
                key={item.country}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-gray-200 text-xs font-medium text-slate-800 shadow-sm"
              >
                <span>{item.country}</span>
                <span className="px-1.5 py-0.5 rounded-full bg-[#fee2e2] text-[#991b1b] text-[10px] font-bold">
                  {item.frequency} {item.frequency === 1 ? 'paper' : 'papers'} ({item.percentage}%)
                </span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
