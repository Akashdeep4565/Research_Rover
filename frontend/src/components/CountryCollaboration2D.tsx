import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  MagnifyingGlassIcon,
  ArrowPathIcon,
  FunnelIcon,
  PlusIcon,
  MinusIcon,
  ArrowsPointingOutIcon,
  ArrowsPointingInIcon,
  ArrowDownTrayIcon,
  GlobeAltIcon,
  ShareIcon,
  XMarkIcon,
  PlayIcon,
  PauseIcon,
} from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import type {
  CountryCollaborationGraphResponse,
  CountryStatisticsResponse,
} from '@/types'

export interface CountryCollaboration2DProps {
  countryData: CountryCollaborationGraphResponse | null
  countryStats: CountryStatisticsResponse | null
  selectedCountry?: string | null
  onSelectCountry?: (countryName: string | null) => void
  downloadBase?: string
}

type Vec3 = [number, number, number]

interface SphereNode {
  id: string
  label: string
  paperCount: number
  collabCount: number
  cluster: number
  color: string
  base: Vec3
  baseRadius: number
  labelSize: number
  iso_a3?: string
}

interface SphereEdge {
  source: string
  target: string
  weight: number
  strokeWidth: number
  opacity: number
}

interface SphereLayout {
  width: number
  height: number
  sphereRadius: number
  nodes: SphereNode[]
  edges: SphereEdge[]
}

type FilterMode = 'all' | 'medium' | 'strong'

const VIEW_W = 900
const VIEW_H = 600
const MAX_VISIBLE_NODES = 55
const MAX_BG_EDGES = 150

// 8-color VOSviewer community palette
const VOS_CLUSTER_COLORS = [
  '#0ea5e9', // sky blue
  '#22c55e', // emerald green
  '#f97316', // orange
  '#a855f7', // purple
  '#eab308', // amber yellow
  '#f43f5e', // coral pink
  '#14b8a6', // teal
  '#6366f1', // indigo
]

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function getLinkId(val: any): string {
  if (val === null || val === undefined) return ''
  if (typeof val === 'object') return String(val.id || '')
  return String(val)
}

// Distribute n points evenly over a unit sphere (golden-angle spiral, matching AnalyticsPage.tsx)
function fibonacciSphere(n: number): Vec3[] {
  const pts: Vec3[] = []
  if (n <= 0) return pts
  const phi = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(Math.max(0, 1 - y * y))
    const t = phi * i
    pts.push([Math.cos(t) * r, y, Math.sin(t) * r])
  }
  return pts
}

// Rotate a 3D point around the Y axis then the X axis (exact AnalyticsPage.tsx matrix)
function rotatePoint([x, y, z]: Vec3, rx: number, ry: number): Vec3 {
  const cyA = Math.cos(ry)
  const syA = Math.sin(ry)
  const x1 = x * cyA + z * syA
  const z1 = -x * syA + z * cyA
  const cxA = Math.cos(rx)
  const sxA = Math.sin(rx)
  const y1 = y * cxA - z1 * sxA
  const z2 = y * sxA + z1 * cxA
  return [x1, y1, z2]
}

// Project a rotated 3D point to 2D with perspective scale (exact AnalyticsPage.tsx formula)
function projectPoint([x, y, z]: Vec3, cx: number, cy: number, radius: number, zoom: number) {
  const persp = 2.6
  const f = persp / (persp - z)
  return {
    x: cx + x * radius * f * zoom,
    y: cy + y * radius * f * zoom,
    scale: f * zoom,
  }
}

/**
 * Assign up to 8 balanced VOSviewer clusters seeded by the top hub countries.
 */
function assignBalancedHubClusters(
  nodeIds: string[],
  links: Array<{ source: string; target: string; weight: number }>,
  paperCountMap: Record<string, number>,
  weightedDegreeMap: Map<string, number>
): Map<string, number> {
  const result = new Map<string, number>()
  if (!nodeIds.length) return result

  const ranked = [...nodeIds].sort((a, b) => {
    const scoreA = (paperCountMap[a] || 1) * 0.7 + (weightedDegreeMap.get(a) || 0) * 0.3
    const scoreB = (paperCountMap[b] || 1) * 0.7 + (weightedDegreeMap.get(b) || 0) * 0.3
    return scoreB - scoreA
  })

  const numClusters = Math.min(VOS_CLUSTER_COLORS.length, ranked.length)
  const clusterCounts = new Array<number>(numClusters).fill(0)
  const maxPerCluster = Math.max(2, Math.floor(nodeIds.length * 0.30))

  for (let c = 0; c < numClusters; c++) {
    result.set(ranked[c], c)
    clusterCounts[c] = 1
  }

  const adj = new Map<string, Array<{ neighbor: string; weight: number }>>()
  nodeIds.forEach((id) => adj.set(id, []))
  links.forEach((l) => {
    adj.get(l.source)?.push({ neighbor: l.target, weight: l.weight || 1 })
    adj.get(l.target)?.push({ neighbor: l.source, weight: l.weight || 1 })
  })

  for (let i = numClusters; i < ranked.length; i++) {
    const id = ranked[i]
    const neighbors = adj.get(id) || []
    const scores = new Array<number>(numClusters).fill(0)

    for (const { neighbor, weight } of neighbors) {
      const nc = result.get(neighbor)
      if (nc !== undefined) scores[nc] += weight
    }

    const candidates = Array.from({ length: numClusters }, (_, c) => c).sort((a, b) => {
      if (scores[b] !== scores[a]) return scores[b] - scores[a]
      return clusterCounts[a] - clusterCounts[b]
    })

    let chosen = candidates.find((c) => clusterCounts[c] < maxPerCluster)
    if (chosen === undefined) {
      chosen = candidates.reduce((best, c) =>
        clusterCounts[c] < clusterCounts[best] ? c : best
      , 0)
    }

    result.set(id, chosen)
    clusterCounts[chosen]++
  }

  return result
}

function buildCountrySphereLayout(
  visibleNodes: Array<{ id: string; label?: string; paper_count?: number; iso_a3?: string }>,
  visibleEdges: Array<{ source: string; target: string; weight: number }>,
  paperCountMap: Record<string, number>,
  degrees: Map<string, number>,
  weightedDegrees: Map<string, number>
): SphereLayout {
  const sphereRadius = Math.min(VIEW_W, VIEW_H) * 0.35
  if (!visibleNodes.length) {
    return { width: VIEW_W, height: VIEW_H, sphereRadius, nodes: [], edges: [] }
  }

  const paperValues = visibleNodes.map((n) => paperCountMap[n.id] || n.paper_count || 1)
  const minPapers = Math.min(...paperValues, 1)
  const maxPapers = Math.max(...paperValues, minPapers + 1)
  const sqrtMin = Math.sqrt(minPapers)
  const sqrtMax = Math.sqrt(maxPapers)
  const sqrtSpan = Math.max(sqrtMax - sqrtMin, 1)
  const maxW = Math.max(...visibleEdges.map((e) => e.weight || 1), 1)

  const clusterMap = assignBalancedHubClusters(
    visibleNodes.map((n) => n.id),
    visibleEdges,
    paperCountMap,
    weightedDegrees
  )

  const sorted = [...visibleNodes].sort((a, b) => {
    const scoreA = (paperCountMap[a.id] || a.paper_count || 1) + (weightedDegrees.get(a.id) || 0) * 0.25
    const scoreB = (paperCountMap[b.id] || b.paper_count || 1) + (weightedDegrees.get(b.id) || 0) * 0.25
    return scoreB - scoreA
  })

  const spherePts = fibonacciSphere(sorted.length)

  const nodes: SphereNode[] = sorted.map((n, idx) => {
    const paperCount = paperCountMap[n.id] || n.paper_count || 1
    const norm = (Math.sqrt(paperCount) - sqrtMin) / sqrtSpan
    const cluster = clusterMap.get(n.id) ?? 0
    return {
      id: n.id,
      label: n.label || n.id,
      paperCount,
      collabCount: degrees.get(n.id) || 0,
      cluster,
      color: VOS_CLUSTER_COLORS[cluster % VOS_CLUSTER_COLORS.length],
      base: spherePts[idx] ?? [0, 0, 0],
      baseRadius: clamp(4.5 + norm * 14.5, 4.5, 19),
      labelSize: clamp(9.5 + norm * 2.5, 9.5, 12),
      iso_a3: n.iso_a3,
    }
  })

  const nodeIdSet = new Set(nodes.map((n) => n.id))
  const edges: SphereEdge[] = visibleEdges
    .filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target))
    .map((e) => {
      const wNorm = (e.weight || 1) / maxW
      return {
        source: e.source,
        target: e.target,
        weight: e.weight || 1,
        strokeWidth: clamp(0.7 + wNorm * 2.8, 0.7, 3.5),
        opacity: clamp(0.28 + wNorm * 0.52, 0.28, 0.8),
      }
    })

  return { width: VIEW_W, height: VIEW_H, sphereRadius, nodes, edges }
}

export function CountryCollaboration2D({
  countryData,
  countryStats,
  selectedCountry,
  onSelectCountry,
  downloadBase,
}: CountryCollaboration2DProps) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const originalBodyOverflow = useRef('')
  const originalHtmlOverflow = useRef('')

  const [activeNodeId, setActiveNodeId] = useState<string | null>(selectedCountry || null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [hoveredLink, setHoveredLink] = useState<{
    source: string
    target: string
    weight: number
  } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [autoRotateEnabled, setAutoRotateEnabled] = useState(true)
  const [exportingPng, setExportingPng] = useState(false)

  // 3D sphere rotation & zoom state (mirrors AnalyticsPage.tsx NetworkGraph)
  const rotXRef = useRef(0.18)
  const rotYRef = useRef(0.35)
  const velRef = useRef({ x: 0, y: 0 })
  const targetRotRef = useRef<{ rx: number; ry: number } | null>(null)
  const draggingRef = useRef(false)
  const dragMovedRef = useRef(false)
  const lastPointerRef = useRef({ x: 0, y: 0 })
  const rafRef = useRef<number | null>(null)
  const [zoom, setZoom] = useState(1)
  const [, setFrame] = useState(0)

  useEffect(() => {
    setActiveNodeId(selectedCountry || null)
  }, [selectedCountry])

  // Fullscreen Escape key + scroll lock restoration
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false)
      }
    }

    if (isFullscreen) {
      originalBodyOverflow.current = document.body.style.overflow
      originalHtmlOverflow.current = document.documentElement.style.overflow
      document.body.style.overflow = 'hidden'
      document.documentElement.style.overflow = 'hidden'
      window.addEventListener('keydown', handleKeyDown)
      return () => window.removeEventListener('keydown', handleKeyDown)
    } else {
      document.body.style.overflow = originalBodyOverflow.current
      document.documentElement.style.overflow = originalHtmlOverflow.current
      window.scrollTo({ left: 0 })
    }
  }, [isFullscreen])

  useEffect(() => {
    return () => {
      document.body.style.overflow = originalBodyOverflow.current
      document.documentElement.style.overflow = originalHtmlOverflow.current
    }
  }, [])

  // Non-passive wheel listener for smooth zoom without page scroll
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const factor = e.ctrlKey
        ? Math.exp(-e.deltaY * 0.01)
        : e.deltaY < 0
        ? 1.12
        : 0.89
      setZoom((z) => clamp(z * factor, 0.4, 4))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [])

  // Paper count lookup from primary countryStats API
  const paperCountMap = useMemo(() => {
    const map: Record<string, number> = {}
    if (countryStats?.countries) {
      countryStats.countries.forEach((c) => {
        if (c?.country) map[c.country] = c.frequency || 0
      })
    } else if (countryData?.nodes) {
      countryData.nodes.forEach((n) => {
        if (n?.id) map[n.id] = n.paper_count || 0
      })
    }
    return map
  }, [countryStats, countryData])

  // Collaboration thresholds
  const { mediumThreshold, strongThreshold } = useMemo(() => {
    if (!countryData?.links || !countryData.links.length) {
      return { mediumThreshold: 2, strongThreshold: 5 }
    }
    const weights = countryData.links.map((l) => l.weight).sort((a, b) => a - b)
    const maxW = weights[weights.length - 1]
    if (maxW <= 2) {
      return { mediumThreshold: 2, strongThreshold: 2 }
    }
    const p50 = weights[Math.floor(weights.length * 0.5)] || 2
    const p75 = weights[Math.floor(weights.length * 0.75)] || 4
    return {
      mediumThreshold: Math.max(2, p50),
      strongThreshold: Math.max(3, p75),
    }
  }, [countryData])

  // Searched country ID
  const searchedMatchId = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q || !countryData?.nodes) return null
    const match = countryData.nodes.find(
      (n) => n.id.toLowerCase().includes(q) || (n.label && n.label.toLowerCase().includes(q))
    )
    return match ? match.id : null
  }, [searchQuery, countryData])

  // Strictly memoized 3D spherical layout (top 55 nodes + top 150 edges)
  const {
    layout,
    topCollaborations,
    neighborMap,
    totalCountryCount,
    totalVisibleLinkCount,
  } = useMemo(() => {
    if (!countryData?.nodes || !countryData.nodes.length) {
      return {
        layout: { width: VIEW_W, height: VIEW_H, sphereRadius: 210, nodes: [], edges: [] } as SphereLayout,
        topCollaborations: [] as Array<{ source: string; target: string; weight: number }>,
        neighborMap: new Map<string, Set<string>>(),
        totalCountryCount: 0,
        totalVisibleLinkCount: 0,
      }
    }

    let cutoff = 1
    if (filterMode === 'medium') cutoff = mediumThreshold
    if (filterMode === 'strong') cutoff = strongThreshold

    const filteredLinks = countryData.links
      .filter((l) => l.weight >= cutoff)
      .map((l) => ({
        source: getLinkId(l.source),
        target: getLinkId(l.target),
        weight: l.weight || 1,
      }))
      .filter((l) => l.source && l.target)

    const neighbors = new Map<string, Set<string>>()
    const degrees = new Map<string, number>()
    const weightedDegrees = new Map<string, number>()
    const connectedIds = new Set<string>()

    filteredLinks.forEach((l) => {
      connectedIds.add(l.source)
      connectedIds.add(l.target)
      if (!neighbors.has(l.source)) neighbors.set(l.source, new Set())
      if (!neighbors.has(l.target)) neighbors.set(l.target, new Set())
      neighbors.get(l.source)!.add(l.target)
      neighbors.get(l.target)!.add(l.source)
      degrees.set(l.source, (degrees.get(l.source) || 0) + 1)
      degrees.set(l.target, (degrees.get(l.target) || 0) + 1)
      weightedDegrees.set(l.source, (weightedDegrees.get(l.source) || 0) + l.weight)
      weightedDegrees.set(l.target, (weightedDegrees.get(l.target) || 0) + l.weight)
    })

    const eligibleNodes = countryData.nodes.filter(
      (n) => filterMode === 'all' || connectedIds.has(n.id)
    )

    const rankedNodes = [...eligibleNodes].sort((a, b) => {
      const scoreA = (paperCountMap[a.id] || a.paper_count || 1) + (weightedDegrees.get(a.id) || 0) * 0.25
      const scoreB = (paperCountMap[b.id] || b.paper_count || 1) + (weightedDegrees.get(b.id) || 0) * 0.25
      return scoreB - scoreA
    })

    const visibleSet = new Set(rankedNodes.slice(0, MAX_VISIBLE_NODES).map((n) => n.id))

    if (searchedMatchId) {
      visibleSet.add(searchedMatchId)
      neighbors.get(searchedMatchId)?.forEach((nb) => visibleSet.add(nb))
    }

    const visibleNodes = eligibleNodes.filter((n) => visibleSet.has(n.id))

    const visibleLinksSorted = filteredLinks
      .filter((l) => visibleSet.has(l.source) && visibleSet.has(l.target))
      .sort((a, b) => b.weight - a.weight)

    const topEdges = visibleLinksSorted.slice(0, MAX_BG_EDGES)
    const edgeKeySet = new Set(topEdges.map((e) => `${e.source}__${e.target}`))

    if (searchedMatchId) {
      for (const l of visibleLinksSorted) {
        if (l.source === searchedMatchId || l.target === searchedMatchId) {
          const key = `${l.source}__${l.target}`
          if (!edgeKeySet.has(key)) {
            edgeKeySet.add(key)
            topEdges.push(l)
          }
        }
      }
    }

    const sphereLayout = buildCountrySphereLayout(
      visibleNodes,
      topEdges,
      paperCountMap,
      degrees,
      weightedDegrees
    )

    const sortedCollabs = [...countryData.links]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 10)
      .map((l) => ({
        source: getLinkId(l.source),
        target: getLinkId(l.target),
        weight: l.weight,
      }))

    return {
      layout: sphereLayout,
      topCollaborations: sortedCollabs,
      neighborMap: neighbors,
      totalCountryCount: eligibleNodes.length,
      totalVisibleLinkCount: filteredLinks.length,
    }
  }, [countryData, paperCountMap, filterMode, mediumThreshold, strongThreshold, searchedMatchId])

  // Extra direct edges for selected or hovered node if not in top 150
  const displayedEdges = useMemo(() => {
    const focusId = activeNodeId || hoveredNodeId
    if (!focusId || !countryData?.links) return layout.edges

    let cutoff = 1
    if (filterMode === 'medium') cutoff = mediumThreshold
    if (filterMode === 'strong') cutoff = strongThreshold

    const nodeSet = new Set(layout.nodes.map((n) => n.id))
    const existingKeys = new Set(layout.edges.map((e) => `${e.source}__${e.target}`))
    const extra: SphereEdge[] = []
    const maxW = Math.max(...layout.edges.map((e) => e.weight), 1)

    for (const l of countryData.links) {
      if (l.weight < cutoff) continue
      const s = getLinkId(l.source)
      const t = getLinkId(l.target)
      if ((s === focusId || t === focusId) && nodeSet.has(s) && nodeSet.has(t)) {
        const key1 = `${s}__${t}`
        const key2 = `${t}__${s}`
        if (!existingKeys.has(key1) && !existingKeys.has(key2)) {
          existingKeys.add(key1)
          const wNorm = (l.weight || 1) / maxW
          extra.push({
            source: s,
            target: t,
            weight: l.weight || 1,
            strokeWidth: clamp(0.7 + wNorm * 2.8, 0.7, 3.5),
            opacity: clamp(0.28 + wNorm * 0.52, 0.28, 0.8),
          })
        }
      }
    }

    return extra.length ? [...layout.edges, ...extra] : layout.edges
  }, [layout.edges, layout.nodes, activeNodeId, hoveredNodeId, countryData, filterMode, mediumThreshold, strongThreshold])

  const shouldAutoRotate =
    autoRotateEnabled &&
    !draggingRef.current &&
    !hoveredNodeId &&
    !activeNodeId &&
    layout.nodes.length > 0

  // Single animation loop for gentle auto-rotation, drag inertia, and smooth focus transitions
  const tick = useCallback(() => {
    let keepRunning = false

    if (targetRotRef.current) {
      const { rx, ry } = targetRotRef.current
      const dRx = rx - rotXRef.current
      // Shortest-angle delta for yaw
      let dRy = ((ry - rotYRef.current + Math.PI) % (Math.PI * 2)) - Math.PI
      if (dRy < -Math.PI) dRy += Math.PI * 2

      rotXRef.current += dRx * 0.16
      rotYRef.current += dRy * 0.16

      if (Math.abs(dRx) < 0.002 && Math.abs(dRy) < 0.002) {
        rotXRef.current = rx
        rotYRef.current = ry
        targetRotRef.current = null
      } else {
        keepRunning = true
      }
    } else if (!draggingRef.current) {
      if (Math.abs(velRef.current.x) >= 0.0004 || Math.abs(velRef.current.y) >= 0.0004) {
        velRef.current.x *= 0.92
        velRef.current.y *= 0.92
        rotYRef.current += velRef.current.x
        rotXRef.current = clamp(rotXRef.current + velRef.current.y, -Math.PI / 2, Math.PI / 2)
        keepRunning = true
      } else {
        velRef.current = { x: 0, y: 0 }
        if (autoRotateEnabled && !hoveredNodeId && !activeNodeId && layout.nodes.length > 0) {
          rotYRef.current += 0.003
          keepRunning = true
        }
      }
    } else {
      keepRunning = true
    }

    setFrame((f) => f + 1)
    if (keepRunning) {
      rafRef.current = requestAnimationFrame(tick)
    } else {
      rafRef.current = null
    }
  }, [autoRotateEnabled, hoveredNodeId, activeNodeId, layout.nodes.length])

  const startRaf = useCallback(() => {
    if (rafRef.current == null) {
      rafRef.current = requestAnimationFrame(tick)
    }
  }, [tick])

  useEffect(() => {
    if (shouldAutoRotate || targetRotRef.current) {
      startRaf()
    }
    return () => {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [shouldAutoRotate, startRaf])

  // Smoothly rotate 3D sphere so a target country faces front center
  const rotateSphereToNode = useCallback(
    (nodeId: string) => {
      const node = layout.nodes.find((n) => n.id === nodeId)
      if (!node) return
      const [bx, by, bz] = node.base
      const targetRy = Math.atan2(-bx, bz)
      const z1 = -bx * Math.sin(targetRy) + bz * Math.cos(targetRy)
      const targetRx = clamp(Math.atan2(by, z1), -Math.PI / 2, Math.PI / 2)
      velRef.current = { x: 0, y: 0 }
      targetRotRef.current = { rx: targetRx, ry: targetRy }
      startRaf()
    },
    [layout.nodes, startRaf]
  )

  const handleSelectNode = useCallback(
    (nodeId: string | null) => {
      setActiveNodeId(nodeId)
      if (onSelectCountry) onSelectCountry(nodeId)
      if (nodeId) rotateSphereToNode(nodeId)
    },
    [onSelectCountry, rotateSphereToNode]
  )

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!searchQuery.trim()) return
    const q = searchQuery.toLowerCase().trim()
    const match = layout.nodes.find(
      (n) => n.id.toLowerCase().includes(q) || n.label.toLowerCase().includes(q)
    )
    if (match) {
      handleSelectNode(match.id)
    } else {
      toast.error(`No country matching "${searchQuery}" found in active graph.`)
    }
  }

  const handleReset = useCallback(() => {
    setActiveNodeId(null)
    setSearchQuery('')
    setFilterMode('all')
    if (onSelectCountry) onSelectCountry(null)
    targetRotRef.current = null
    velRef.current = { x: 0, y: 0 }
    rotXRef.current = 0.18
    rotYRef.current = 0.35
    setZoom(1)
    setFrame((f) => f + 1)
    if (autoRotateEnabled) startRaf()
  }, [onSelectCountry, autoRotateEnabled, startRaf])

  // Pointer drag handlers for 3D sphere rotation
  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    targetRotRef.current = null
    draggingRef.current = true
    dragMovedRef.current = false
    lastPointerRef.current = { x: e.clientX, y: e.clientY }
    velRef.current = { x: 0, y: 0 }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    startRaf()
  }

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return
    const dx = e.clientX - lastPointerRef.current.x
    const dy = e.clientY - lastPointerRef.current.y
    if (Math.hypot(dx, dy) > 2) dragMovedRef.current = true
    lastPointerRef.current = { x: e.clientX, y: e.clientY }
    rotYRef.current += dx * 0.006
    rotXRef.current = clamp(rotXRef.current - dy * 0.006, -Math.PI / 2, Math.PI / 2)
    velRef.current = { x: dx * 0.006, y: -dy * 0.006 }
  }

  const handlePointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!draggingRef.current) return
    draggingRef.current = false
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {
      /* ignore */
    }
    startRaf()
  }

  // Export CSV Handler (exports complete un-capped API links)
  const handleDownloadCSV = () => {
    if (!countryData?.links || countryData.links.length === 0) {
      toast.error('No country collaboration data available to export.')
      return
    }

    const headers = [
      'Source Country',
      'Source ISO_A3',
      'Source Paper Count',
      'Target Country',
      'Target ISO_A3',
      'Target Paper Count',
      'Collaboration Weight',
    ]

    const nodeMap = new Map<string, { iso_a3?: string; paperCount: number }>()
    if (countryData.nodes) {
      countryData.nodes.forEach((n) => {
        nodeMap.set(n.id, {
          iso_a3: n.iso_a3,
          paperCount: paperCountMap[n.id] || n.paper_count || 0,
        })
      })
    }

    const escapeCsv = (val: any) => `"${String(val ?? '').replace(/"/g, '""')}"`

    const rows = countryData.links.map((link) => {
      const sId = getLinkId(link.source)
      const tId = getLinkId(link.target)
      const sNode = nodeMap.get(sId)
      const tNode = nodeMap.get(tId)

      return [
        escapeCsv(sId),
        escapeCsv(sNode?.iso_a3 || ''),
        sNode?.paperCount ?? (paperCountMap[sId] || ''),
        escapeCsv(tId),
        escapeCsv(tNode?.iso_a3 || ''),
        tNode?.paperCount ?? (paperCountMap[tId] || ''),
        link.weight || 1,
      ]
    })

    const csvContent = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n')
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const filename = downloadBase
      ? `${downloadBase}_country_collaboration.csv`
      : 'research_rover_country_collaboration.csv'
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    toast.success(`Exported ${rows.length} collaboration links to ${filename}`)
  }

  // Export 3D Spherical Collaboration Network as high-resolution PNG
  const handleDownloadPNG = () => {
    const svgEl = svgRef.current
    if (!svgEl || !layout.nodes.length) {
      toast.error('No collaboration network available to export.')
      return
    }

    setExportingPng(true)
    try {
      const cloned = svgEl.cloneNode(true) as SVGSVGElement
      cloned.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      cloned.setAttribute('width', String(layout.width))
      cloned.setAttribute('height', String(layout.height))

      const svgMarkup = new XMLSerializer().serializeToString(cloned)
      const svgBlob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' })
      const svgUrl = URL.createObjectURL(svgBlob)

      const img = new Image()
      img.onload = () => {
        try {
          const W = 1800
          const H = 1240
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

          // Header Banner
          ctx.fillStyle = '#0ea5e9'
          ctx.beginPath()
          ctx.arc(40, 38, 6, 0, Math.PI * 2)
          ctx.fill()

          ctx.fillStyle = '#0f172a'
          ctx.font = 'bold 26px Inter, system-ui, sans-serif'
          ctx.fillText('International Country Collaboration Network', 58, 46)

          const subtitleParts = [
            `${totalCountryCount} countries`,
            `${totalVisibleLinkCount} collaboration links`,
          ]
          if (strongestPair) {
            subtitleParts.push(
              `Strongest Pair: ${strongestPair.source} ↔ ${strongestPair.target} (${strongestPair.weight})`
            )
          }
          ctx.fillStyle = '#64748b'
          ctx.font = '500 14px Inter, system-ui, sans-serif'
          ctx.fillText(subtitleParts.join('  •  '), 58, 70)

          ctx.strokeStyle = '#e2e8f0'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.moveTo(28, 86)
          ctx.lineTo(W - 28, 86)
          ctx.stroke()

          // Draw 3D Spherical Network SVG centered
          const areaX = 24
          const areaY = 94
          const areaW = W - 48
          const areaH = 1070
          const scale = Math.min(areaW / layout.width, areaH / layout.height)
          const drawW = layout.width * scale
          const drawH = layout.height * scale
          const drawX = areaX + (areaW - drawW) / 2
          const drawY = areaY + (areaH - drawH) / 2
          ctx.drawImage(img, drawX, drawY, drawW, drawH)

          // Compact Cluster Legend Footer
          ctx.strokeStyle = '#e2e8f0'
          ctx.beginPath()
          ctx.moveTo(28, H - 56)
          ctx.lineTo(W - 28, H - 56)
          ctx.stroke()

          let cx = 36
          VOS_CLUSTER_COLORS.forEach((col, i) => {
            ctx.fillStyle = col
            ctx.beginPath()
            ctx.arc(cx, H - 28, 6, 0, Math.PI * 2)
            ctx.fill()
            ctx.fillStyle = '#475569'
            ctx.font = '600 12px Inter, system-ui, sans-serif'
            const label = `Cluster ${i + 1}`
            ctx.fillText(label, cx + 12, H - 24)
            cx += ctx.measureText(label).width + 32
          })

          const footerNote = '3D spherical projection • Generated by Research Rover'
          ctx.fillStyle = '#64748b'
          ctx.font = '500 12px Inter, system-ui, sans-serif'
          const nw = ctx.measureText(footerNote).width
          ctx.fillText(footerNote, W - 36 - nw, H - 24)

          canvas.toBlob((pngBlob) => {
            URL.revokeObjectURL(svgUrl)
            if (!pngBlob) {
              setExportingPng(false)
              return
            }
            const pngUrl = URL.createObjectURL(pngBlob)
            const a = document.createElement('a')
            a.href = pngUrl
            a.download = 'country_collaboration_network.png'
            document.body.appendChild(a)
            a.click()
            document.body.removeChild(a)
            setTimeout(() => URL.revokeObjectURL(pngUrl), 1000)
            toast.success('Exported country_collaboration_network.png')
            setExportingPng(false)
          }, 'image/png')
        } catch {
          URL.revokeObjectURL(svgUrl)
          toast.error('Could not export collaboration network PNG')
          setExportingPng(false)
        }
      }
      img.onerror = () => {
        URL.revokeObjectURL(svgUrl)
        toast.error('Could not render collaboration network SVG')
        setExportingPng(false)
      }
      img.src = svgUrl
    } catch {
      toast.error('Could not export collaboration network PNG')
      setExportingPng(false)
    }
  }

  // Per-frame 3D projection + back-to-front depth sort (exact AnalyticsPage.tsx pattern)
  const cx = layout.width / 2
  const cy = layout.height / 2
  const rendered = layout.nodes
    .map((n) => {
      const r = rotatePoint(n.base, rotXRef.current, rotYRef.current)
      const p = projectPoint(r, cx, cy, layout.sphereRadius, zoom)
      const depthT = (r[2] + 1) / 2 // 0 = back, 1 = front
      return {
        ...n,
        x: p.x,
        y: p.y,
        depth: r[2],
        depthT,
        drawRadius: Math.max(1.5, n.baseRadius * p.scale),
        opacity: 0.32 + 0.68 * depthT,
      }
    })
    .sort((a, b) => a.depth - b.depth)

  const posMap = new Map(rendered.map((n) => [n.id, n]))

  // Label collision avoidance prioritizing selected/hovered/searched/collaborators & front-hemisphere hubs
  const placedLabels: Array<{ x1: number; y1: number; x2: number; y2: number }> = []
  const labelOrdered = [...rendered].sort((a, b) => {
    const aPri =
      a.id === activeNodeId ||
      a.id === hoveredNodeId ||
      a.id === searchedMatchId ||
      neighborMap.get(activeNodeId || '')?.has(a.id)
        ? 1
        : 0
    const bPri =
      b.id === activeNodeId ||
      b.id === hoveredNodeId ||
      b.id === searchedMatchId ||
      neighborMap.get(activeNodeId || '')?.has(b.id)
        ? 1
        : 0
    if (aPri !== bPri) return bPri - aPri
    // Front-hemisphere & prominence score
    return b.depthT * 0.45 + (b.paperCount / Math.max(rendered[rendered.length - 1]?.paperCount || 1, 1)) * 0.55 -
      (a.depthT * 0.45 + (a.paperCount / Math.max(rendered[rendered.length - 1]?.paperCount || 1, 1)) * 0.55)
  })

  const visibleLabels: typeof rendered = []
  for (const n of labelOrdered) {
    const isSelected = activeNodeId === n.id
    const isHovered = hoveredNodeId === n.id
    const isSearched = searchedMatchId === n.id
    const isNeighbor = activeNodeId ? neighborMap.get(activeNodeId)?.has(n.id) : false
    const isFaded = Boolean(activeNodeId && !isSelected && !isNeighbor)
    if (isFaded) continue

    const isPriority = isSelected || isHovered || isSearched || isNeighbor
    if (!isPriority && n.depth < -0.35 && zoom < 1.3) continue

    const textW = (n.label || n.id).length * n.labelSize * 0.54
    const labelY = n.y + n.drawRadius + n.labelSize + 2
    const box = {
      x1: n.x - textW / 2 - 2,
      y1: labelY - n.labelSize,
      x2: n.x + textW / 2 + 2,
      y2: labelY + 2,
    }
    const collides = placedLabels.some(
      (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
    )
    if (isPriority || !collides) {
      placedLabels.push(box)
      visibleLabels.push(n)
    }
  }

  const selectedNodeInfo = useMemo(() => {
    if (!activeNodeId) return null
    const node = layout.nodes.find((n) => n.id === activeNodeId)
    const neighbors = neighborMap.get(activeNodeId)
    return {
      name: activeNodeId,
      papers: node?.paperCount || paperCountMap[activeNodeId] || 0,
      collabCount: neighbors ? neighbors.size : 0,
    }
  }, [activeNodeId, layout.nodes, neighborMap, paperCountMap])

  const strongestPair = topCollaborations[0] || null

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-white text-slate-900 w-full h-full overflow-hidden'
          : 'flex flex-col rounded-2xl border border-gray-200 dark:border-slate-800/60 bg-white dark:bg-slate-900 shadow-sm overflow-hidden w-full max-w-full'
      }
    >
      {/* ── 1. Statistics & Actions Header ── */}
      <div
        className={`flex flex-wrap items-center justify-between gap-4 border-b border-gray-200 px-6 py-4 ${
          isFullscreen
            ? 'bg-white'
            : 'dark:border-slate-800/60 bg-gray-50/50 dark:bg-slate-900/50'
        }`}
      >
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-500/20 bg-sky-500/10 text-sky-500">
            <GlobeAltIcon className="h-5 w-5" />
          </div>
          <div>
            <h3
              className={`text-base font-bold ${
                isFullscreen ? 'text-slate-900' : 'text-gray-900 dark:text-slate-100'
              }`}
            >
              International Country Collaboration Network
            </h3>
            <p
              className={`text-xs ${
                isFullscreen ? 'text-slate-500' : 'text-gray-500 dark:text-slate-400'
              }`}
            >
              3D spherical co-authorship network — drag to rotate, scroll to zoom, click countries to inspect
            </p>
          </div>
        </div>

        {/* Compact Metrics Banner & Global Action Controls */}
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div
            className={`rounded-xl border border-gray-200 px-3 py-1.5 shadow-2xs ${
              isFullscreen ? 'bg-slate-50' : 'dark:border-slate-800 bg-white dark:bg-slate-800/60'
            }`}
          >
            <span className={isFullscreen ? 'text-slate-500' : 'text-gray-400 dark:text-slate-500'}>
              Countries:{' '}
            </span>
            <span
              className={`font-bold ${
                isFullscreen ? 'text-slate-900' : 'text-gray-900 dark:text-slate-100'
              }`}
            >
              {totalCountryCount}
            </span>
          </div>

          <div
            className={`rounded-xl border border-gray-200 px-3 py-1.5 shadow-2xs ${
              isFullscreen ? 'bg-slate-50' : 'dark:border-slate-800 bg-white dark:bg-slate-800/60'
            }`}
          >
            <span className={isFullscreen ? 'text-slate-500' : 'text-gray-400 dark:text-slate-500'}>
              Visible Links:{' '}
            </span>
            <span className="font-bold text-sky-600 dark:text-sky-400">
              {totalVisibleLinkCount}
            </span>
          </div>

          {strongestPair && (
            <div
              className={`rounded-xl border border-gray-200 px-3 py-1.5 shadow-2xs hidden md:block ${
                isFullscreen ? 'bg-slate-50' : 'dark:border-slate-800 bg-white dark:bg-slate-800/60'
              }`}
            >
              <span className={isFullscreen ? 'text-slate-500' : 'text-gray-400 dark:text-slate-500'}>
                Strongest Pair:{' '}
              </span>
              <span className="font-bold text-emerald-600 dark:text-emerald-400">
                {strongestPair.source} ↔ {strongestPair.target} ({strongestPair.weight})
              </span>
            </div>
          )}

          {/* Download PNG Button */}
          <button
            type="button"
            onClick={handleDownloadPNG}
            disabled={exportingPng || !layout.nodes.length}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
              isFullscreen
                ? 'border-gray-200 bg-white text-slate-700 hover:bg-gray-50'
                : 'border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700'
            }`}
            title="Download 3D spherical collaboration network as PNG"
          >
            <ArrowDownTrayIcon className="h-3.5 w-3.5" />
            {exportingPng ? 'Exporting…' : 'Download PNG'}
          </button>

          {/* Download CSV Button */}
          <button
            type="button"
            onClick={handleDownloadCSV}
            className="flex items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-600 dark:text-sky-400 px-3 py-1.5 text-xs font-semibold transition"
            title="Download collaboration network as CSV"
          >
            <ArrowDownTrayIcon className="h-3.5 w-3.5" />
            Export CSV
          </button>

          {/* Fullscreen Button */}
          <button
            type="button"
            onClick={() => setIsFullscreen((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              isFullscreen
                ? 'border-sky-500 bg-sky-50 text-sky-700 hover:bg-sky-100'
                : 'border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700'
            }`}
            title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Expand Fullscreen'}
          >
            {isFullscreen ? (
              <>
                <ArrowsPointingInIcon className="h-3.5 w-3.5 text-sky-600" />
                Exit Fullscreen
              </>
            ) : (
              <>
                <ArrowsPointingOutIcon className="h-3.5 w-3.5" />
                Fullscreen
              </>
            )}
          </button>
        </div>
      </div>

      {/* ── 2. Controls Row: Search, Filters, Rotate & Reset ── */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 px-6 py-3 ${
          isFullscreen ? 'bg-white' : 'dark:border-slate-800/60 bg-white dark:bg-slate-900'
        }`}
      >
        <form onSubmit={handleSearchSubmit} className="relative flex-1 min-w-[200px] max-w-md">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search country (e.g. United States, India, Germany)..."
            className={`w-full rounded-xl border border-gray-200 pl-9 pr-8 py-1.5 text-xs placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-sky-500 ${
              isFullscreen
                ? 'bg-gray-50 text-slate-900'
                : 'dark:border-slate-800 bg-gray-50 dark:bg-slate-800/50 text-gray-900 dark:text-slate-100'
            }`}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400 hover:text-gray-600 dark:hover:text-slate-200"
            >
              ×
            </button>
          )}
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`flex items-center gap-1 rounded-xl border border-gray-200 p-1 ${
              isFullscreen ? 'bg-gray-50' : 'dark:border-slate-800 bg-gray-50 dark:bg-slate-800/50'
            }`}
          >
            <span className="px-2 text-[11px] font-semibold text-gray-400 dark:text-slate-500 flex items-center gap-1">
              <FunnelIcon className="h-3 w-3" /> Filter:
            </span>
            {(['all', 'medium', 'strong'] as FilterMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilterMode(mode)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold capitalize transition ${
                  filterMode === mode
                    ? isFullscreen
                      ? 'bg-white text-sky-600 shadow-2xs'
                      : 'bg-white dark:bg-slate-700 text-sky-600 dark:text-sky-400 shadow-2xs'
                    : isFullscreen
                    ? 'text-slate-600 hover:text-slate-900'
                    : 'text-gray-500 dark:text-slate-400 hover:text-gray-900 dark:hover:text-slate-200'
                }`}
              >
                {mode === 'all'
                  ? 'All'
                  : mode === 'medium'
                  ? `Medium+ (≥${mediumThreshold})`
                  : `Strong (≥${strongThreshold})`}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setAutoRotateEnabled((prev) => !prev)}
            className={`flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              autoRotateEnabled
                ? 'border-sky-300 bg-sky-50 text-sky-700 hover:bg-sky-100'
                : isFullscreen
                ? 'border-gray-200 bg-white text-slate-700 hover:bg-gray-50'
                : 'border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-800 text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700'
            }`}
            title={autoRotateEnabled ? 'Pause 3D sphere rotation' : 'Resume 3D sphere rotation'}
          >
            {autoRotateEnabled ? (
              <>
                <PauseIcon className="h-3.5 w-3.5" />
                Pause
              </>
            ) : (
              <>
                <PlayIcon className="h-3.5 w-3.5" />
                Rotate
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleReset}
            className={`flex items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-1.5 text-xs font-semibold transition ${
              isFullscreen
                ? 'bg-white text-slate-700 hover:bg-gray-50'
                : 'dark:border-slate-800 bg-white dark:bg-slate-800 text-gray-600 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-700'
            }`}
            title="Reset filters, rotation and zoom"
          >
            <ArrowPathIcon className="h-3.5 w-3.5" />
            Reset View
          </button>
        </div>
      </div>

      {/* ── 3. Main 3D Spherical SVG Canvas & Sidebar Area ── */}
      <div
        className={
          isFullscreen
            ? 'relative flex flex-col lg:flex-row w-full flex-1 min-h-0 overflow-hidden bg-white'
            : 'relative flex flex-col xl:flex-row w-full min-h-[520px] max-w-full overflow-hidden'
        }
      >
        {/* Pure White (#FFFFFF) 3D Spherical SVG Canvas */}
        <div
          style={{ backgroundColor: '#ffffff' }}
          className={`relative flex-1 min-w-0 bg-white overflow-hidden max-w-full ${
            isFullscreen ? 'h-full min-h-0' : 'min-h-[520px] h-[560px] xl:h-[600px]'
          }`}
        >
          {layout.nodes.length > 0 ? (
            <svg
              ref={svgRef}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              preserveAspectRatio="xMidYMid meet"
              className="block h-full w-full cursor-grab touch-none select-none active:cursor-grabbing"
              role="img"
              aria-label="Country collaboration 3D spherical network — drag to rotate, scroll to zoom"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerLeave={handlePointerUp}
            >
              <rect width={layout.width} height={layout.height} fill="#ffffff" />

              {/* Edges */}
              {displayedEdges.map((edge, i) => {
                const s = posMap.get(edge.source)
                const t = posMap.get(edge.target)
                if (!s || !t) return null

                const depthFade = 0.55 + 0.45 * ((Math.min(s.depth, t.depth) + 1) / 2)
                const isConnectedToActive =
                  activeNodeId && (edge.source === activeNodeId || edge.target === activeNodeId)
                const isConnectedToHover =
                  hoveredNodeId && (edge.source === hoveredNodeId || edge.target === hoveredNodeId)
                const isFaded = activeNodeId ? !isConnectedToActive : false

                const stroke =
                  isConnectedToActive || isConnectedToHover
                    ? '#0284c7'
                    : isFaded
                    ? '#cbd5e1'
                    : edge.opacity > 0.5
                    ? '#64748b'
                    : '#94a3b8'
                const opacity =
                  isConnectedToActive || isConnectedToHover
                    ? 0.92
                    : isFaded
                    ? 0.08
                    : edge.opacity * depthFade
                const width =
                  isConnectedToActive || isConnectedToHover
                    ? edge.strokeWidth * 1.45
                    : edge.strokeWidth

                return (
                  <line
                    key={`${edge.source}-${edge.target}-${i}`}
                    x1={s.x}
                    y1={s.y}
                    x2={t.x}
                    y2={t.y}
                    stroke={stroke}
                    strokeWidth={width}
                    strokeLinecap="round"
                    opacity={opacity}
                    className="cursor-pointer"
                    onMouseEnter={() =>
                      setHoveredLink({
                        source: edge.source,
                        target: edge.target,
                        weight: edge.weight,
                      })
                    }
                    onMouseLeave={() => setHoveredLink(null)}
                  />
                )
              })}

              {/* Depth-sorted Nodes (far -> near) */}
              {rendered.map((node) => {
                const isSelected = activeNodeId === node.id
                const isHovered = hoveredNodeId === node.id
                const isNeighbor = activeNodeId
                  ? neighborMap.get(activeNodeId)?.has(node.id)
                  : false
                const isFaded = Boolean(activeNodeId && !isSelected && !isNeighbor)

                return (
                  <g key={node.id} opacity={isFaded ? 0.16 : node.opacity}>
                    {(isSelected || isHovered || isNeighbor) && (
                      <circle
                        cx={node.x}
                        cy={node.y}
                        r={node.drawRadius + (isSelected ? 4.5 : 3)}
                        fill={isSelected ? 'rgba(14, 165, 233, 0.16)' : 'none'}
                        stroke={isSelected || isHovered ? '#0284c7' : '#059669'}
                        strokeWidth={isSelected ? 2 : 1.5}
                      />
                    )}
                    <circle
                      cx={node.x}
                      cy={node.y}
                      r={node.drawRadius}
                      fill={node.color}
                      stroke="rgba(15, 23, 42, 0.22)"
                      strokeWidth={0.8}
                      className="cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (!dragMovedRef.current) {
                          handleSelectNode(activeNodeId === node.id ? null : node.id)
                        }
                      }}
                      onMouseEnter={() => setHoveredNodeId(node.id)}
                      onMouseLeave={() => setHoveredNodeId(null)}
                    />
                  </g>
                )
              })}

              {/* Labels (front-most & priority nodes, dark slate with white halo) */}
              {visibleLabels.map((node) => {
                const isSelected = activeNodeId === node.id
                return (
                  <text
                    key={`label-${node.id}`}
                    x={node.x}
                    y={node.y + node.drawRadius + node.labelSize + 2}
                    textAnchor="middle"
                    fill={isSelected ? '#0369a1' : '#1e293b'}
                    fontSize={node.labelSize}
                    fontWeight={600}
                    opacity={node.opacity}
                    className="pointer-events-none select-none"
                    style={{
                      paintOrder: 'stroke',
                      stroke: 'rgba(255,255,255,0.92)',
                      strokeWidth: 3,
                      strokeLinejoin: 'round',
                    }}
                  >
                    {node.label || node.id}
                  </text>
                )
              })}
            </svg>
          ) : (
            <div className="flex h-full min-h-[400px] flex-col items-center justify-center bg-white p-8 text-center text-slate-600">
              <GlobeAltIcon className="mb-3 h-10 w-10 text-slate-400" />
              <p className="text-sm font-semibold text-slate-700">
                No international collaboration data available for this dataset.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Try selecting another research dataset or adjusting the strength filter.
              </p>
            </div>
          )}

          {/* Floating Zoom, Rotate & Fullscreen Controls */}
          <div className="absolute bottom-4 left-4 flex flex-col gap-1 rounded-xl border border-gray-200 bg-white/95 p-1 backdrop-blur-md shadow-md z-10">
            <button
              type="button"
              onClick={() => setZoom((z) => clamp(z * 1.2, 0.4, 4))}
              title="Zoom In"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
            >
              <PlusIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => clamp(z * 0.83, 0.4, 4))}
              title="Zoom Out"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
            >
              <MinusIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setAutoRotateEnabled((prev) => !prev)}
              title={autoRotateEnabled ? 'Pause Rotation' : 'Resume Rotation'}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${
                autoRotateEnabled
                  ? 'text-sky-600 bg-sky-50 hover:bg-sky-100'
                  : 'text-slate-700 hover:bg-gray-100 hover:text-slate-900'
              }`}
            >
              {autoRotateEnabled ? (
                <PauseIcon className="h-4 w-4" />
              ) : (
                <PlayIcon className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={handleReset}
              title="Reset View"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
            >
              <ArrowPathIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setIsFullscreen((prev) => !prev)}
              title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Open Fullscreen'}
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
            >
              {isFullscreen ? (
                <ArrowsPointingInIcon className="h-4 w-4 text-sky-600" />
              ) : (
                <ArrowsPointingOutIcon className="h-4 w-4" />
              )}
            </button>
          </div>

          {/* Hover Tooltip Overlay for Nodes */}
          {hoveredNodeId && (
            <div className="absolute top-4 left-4 pointer-events-none z-10 rounded-xl border border-gray-200 bg-white/95 p-3 text-xs text-slate-700 backdrop-blur-md shadow-xl">
              <p className="font-bold text-sky-700 text-sm">{hoveredNodeId}</p>
              <div className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                <p>
                  Publications:{' '}
                  <span className="font-semibold text-slate-900">
                    {(paperCountMap[hoveredNodeId] || 0).toLocaleString()}
                  </span>
                </p>
                <p>
                  International collaborations:{' '}
                  <span className="font-semibold text-emerald-700">
                    {neighborMap.get(hoveredNodeId)?.size || 0} countries
                  </span>
                </p>
              </div>
            </div>
          )}

          {/* Hover Tooltip Overlay for Links */}
          {hoveredLink && !hoveredNodeId && (
            <div className="absolute top-4 left-4 pointer-events-none z-10 rounded-xl border border-gray-200 bg-white/95 p-3 text-xs text-slate-700 backdrop-blur-md shadow-xl">
              <p className="font-bold text-emerald-700">
                {hoveredLink.source} ↔ {hoveredLink.target}
              </p>
              <p className="mt-1 text-[11px] text-slate-600">
                Collaboration weight:{' '}
                <span className="font-semibold text-slate-900">{hoveredLink.weight}</span>
              </p>
            </div>
          )}
        </div>

        {/* ── 4. Top Collaborations & Country Inspection Sidebar ── */}
        <div
          className={
            isFullscreen
              ? 'w-full lg:w-80 h-full border-t lg:border-t-0 lg:border-l border-gray-200 bg-slate-50/90 p-4 flex flex-col justify-between overflow-y-auto text-slate-900'
              : 'w-full xl:w-72 border-t xl:border-t-0 xl:border-l border-gray-200 dark:border-slate-800/60 bg-gray-50/50 dark:bg-slate-900/50 p-4 flex flex-col justify-between overflow-y-auto max-h-[600px]'
          }
        >
          <div>
            <div className="flex items-center justify-between mb-3">
              <h4
                className={`text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 ${
                  isFullscreen ? 'text-slate-700' : 'text-gray-700 dark:text-slate-300'
                }`}
              >
                <ShareIcon className="h-4 w-4 text-sky-500" /> Top Collaborations
              </h4>
              <span className="text-[10px] font-semibold text-gray-400 dark:text-slate-500">
                By Weight
              </span>
            </div>

            <div className="space-y-2">
              {topCollaborations.map((collab, idx) => {
                const isPairActive =
                  activeNodeId === collab.source || activeNodeId === collab.target
                return (
                  <button
                    key={`${collab.source}-${collab.target}-${idx}`}
                    type="button"
                    onClick={() => handleSelectNode(collab.source)}
                    className={`w-full text-left p-2.5 rounded-xl border text-xs transition flex items-center justify-between gap-2 ${
                      isPairActive
                        ? isFullscreen
                          ? 'border-sky-500 bg-sky-50 text-sky-700 font-semibold'
                          : 'border-sky-500 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 font-semibold'
                        : isFullscreen
                        ? 'border-gray-200 bg-white text-slate-700 hover:border-sky-300'
                        : 'border-gray-200 dark:border-slate-800/80 bg-white dark:bg-slate-800/60 text-gray-700 dark:text-slate-300 hover:border-sky-300 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="truncate font-medium">
                      <span>{collab.source}</span>
                      <span className="mx-1 text-gray-400">↔</span>
                      <span>{collab.target}</span>
                    </div>
                    <span className="shrink-0 rounded-md bg-sky-100 dark:bg-sky-900/40 px-2 py-0.5 text-[11px] font-bold text-sky-600 dark:text-sky-400">
                      {collab.weight}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {selectedNodeInfo && (
            <div
              className={`mt-4 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3.5 text-xs ${
                isFullscreen ? 'text-sky-900' : 'text-sky-900 dark:text-sky-100'
              }`}
            >
              <div className="flex items-center justify-between font-bold mb-1">
                <span>{selectedNodeInfo.name}</span>
                <button
                  type="button"
                  onClick={() => handleSelectNode(null)}
                  className="text-sky-500 hover:text-sky-700 dark:hover:text-sky-300 text-sm"
                  title="Clear selection"
                >
                  <XMarkIcon className="h-4 w-4" />
                </button>
              </div>
              <p className="text-[11px] opacity-90">
                Publications:{' '}
                <span className="font-semibold">{selectedNodeInfo.papers.toLocaleString()}</span>
              </p>
              <p className="text-[11px] opacity-90">
                Direct Collaborators:{' '}
                <span className="font-semibold">{selectedNodeInfo.collabCount} countries</span>
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
