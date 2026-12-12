import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ForceGraph3D from 'react-force-graph-3d'
import SpriteText from 'three-spritetext'
import * as THREE from 'three'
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
import { CountryCollaboration2D } from './CountryCollaboration2D'

export interface CountryCollaboration3DProps {
  countryData: CountryCollaborationGraphResponse | null
  countryStats: CountryStatisticsResponse | null
  selectedCountry?: string | null
  onSelectCountry?: (countryName: string | null) => void
  downloadBase?: string
  onSwitchTo2D?: () => void
}

interface GraphNode {
  id: string
  label: string
  paperCount: number
  collabCount: number
  cluster: number
  color: string
  val: number
  iso_a3?: string
  x?: number
  y?: number
  z?: number
  fx?: number
  fy?: number
  fz?: number
}

interface GraphLink {
  source: string | GraphNode
  target: string | GraphNode
  weight: number
}

type FilterMode = 'all' | 'medium' | 'strong'

// VOSviewer-inspired community palette for pure white (#FFFFFF) background
const VOS_CLUSTER_COLORS = [
  '#14b8a6', // teal
  '#22c55e', // emerald green
  '#0ea5e9', // sky blue
  '#f97316', // orange
  '#a855f7', // purple
  '#eab308', // amber yellow
  '#f43f5e', // coral pink
  '#6366f1', // indigo
]

function getLinkId(val: any): string {
  if (val === null || val === undefined) return ''
  if (typeof val === 'object') return String(val.id || '')
  return String(val)
}

function checkWebGLSupport(): boolean {
  try {
    const canvas = document.createElement('canvas')
    return Boolean(
      window.WebGLRenderingContext &&
        (canvas.getContext('webgl') || canvas.getContext('experimental-webgl'))
    )
  } catch {
    return false
  }
}

function assignCountryCommunities(
  nodeIds: string[],
  links: Array<{ source: string; target: string; weight: number }>,
  paperCountMap: Record<string, number>
): Map<string, number> {
  const community = new Map<string, number>()
  const sortedIds = [...nodeIds].sort(
    (a, b) => (paperCountMap[b] || 0) - (paperCountMap[a] || 0)
  )
  sortedIds.forEach((id, idx) => community.set(id, idx))

  const adj = new Map<string, Array<{ neighbor: string; weight: number }>>()
  nodeIds.forEach((id) => adj.set(id, []))
  links.forEach((l) => {
    adj.get(l.source)?.push({ neighbor: l.target, weight: l.weight || 1 })
    adj.get(l.target)?.push({ neighbor: l.source, weight: l.weight || 1 })
  })

  // Deterministic weighted label propagation
  for (let iter = 0; iter < 8; iter++) {
    let changed = false
    for (const id of sortedIds) {
      const neighbors = adj.get(id) || []
      if (!neighbors.length) continue
      const scores = new Map<number, number>()
      for (const { neighbor, weight } of neighbors) {
        const c = community.get(neighbor) ?? 0
        scores.set(c, (scores.get(c) || 0) + weight)
      }
      let bestCluster = community.get(id) ?? 0
      let bestScore = -1
      for (const [c, s] of scores.entries()) {
        if (s > bestScore || (s === bestScore && c < bestCluster)) {
          bestScore = s
          bestCluster = c
        }
      }
      if (bestCluster !== community.get(id)) {
        community.set(id, bestCluster)
        changed = true
      }
    }
    if (!changed) break
  }

  const clusterVolume = new Map<number, number>()
  for (const id of sortedIds) {
    const c = community.get(id) ?? 0
    clusterVolume.set(c, (clusterVolume.get(c) || 0) + (paperCountMap[id] || 1))
  }
  const orderedClusters = [...clusterVolume.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([c]) => c)
  const remap = new Map<number, number>()
  orderedClusters.forEach((c, idx) => remap.set(c, idx))

  const result = new Map<string, number>()
  for (const id of nodeIds) {
    const raw = community.get(id) ?? 0
    result.set(id, remap.get(raw) ?? 0)
  }
  return result
}

export function CountryCollaboration3D({
  countryData,
  countryStats,
  selectedCountry,
  onSelectCountry,
  downloadBase,
  onSwitchTo2D,
}: CountryCollaboration3DProps) {
  const fgRef = useRef<any>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const [webGLAvailable] = useState<boolean>(() => checkWebGLSupport())
  const [dimensions, setDimensions] = useState({ width: 800, height: 540 })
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
  const [isOrbitDragging, setIsOrbitDragging] = useState(false)

  const normalDimensionsRef = useRef<{ width: number; height: number }>({
    width: 800,
    height: 540,
  })
  const originalBodyOverflow = useRef('')
  const originalHtmlOverflow = useRef('')
  const hasInitialFitRef = useRef(false)
  const activeNodeRef = useRef<string | null>(activeNodeId)
  activeNodeRef.current = activeNodeId

  // Sync external selectedCountry prop
  useEffect(() => {
    setActiveNodeId(selectedCountry || null)
  }, [selectedCountry])

  // If WebGL is unavailable, render clean 2D fallback seamlessly
  if (!webGLAvailable) {
    return (
      <CountryCollaboration2D
        countryData={countryData}
        countryStats={countryStats}
        selectedCountry={selectedCountry}
        onSelectCountry={onSelectCountry}
        downloadBase={downloadBase}
      />
    )
  }

  // Responsive container sizing
  const updateSize = useCallback(() => {
    if (!containerRef.current) return
    const rect = containerRef.current.getBoundingClientRect()
    const w = Math.floor(rect.width) || containerRef.current.clientWidth || 800
    const h = Math.floor(rect.height) || containerRef.current.clientHeight || 540
    const finalW = Math.max(300, w)
    const finalH = Math.max(320, h)
    if (!isFullscreen) {
      normalDimensionsRef.current = { width: finalW, height: finalH }
    }
    setDimensions({ width: finalW, height: finalH })
  }, [isFullscreen])

  useEffect(() => {
    if (!containerRef.current) return
    updateSize()
    const observer = new ResizeObserver(() => updateSize())
    observer.observe(containerRef.current)
    return () => observer.disconnect()
  }, [updateSize])

  // Fullscreen lifecycle + body scroll lock + clean restoration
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

      const timer = setTimeout(() => {
        updateSize()
        fgRef.current?.zoomToFit?.(400, 45)
      }, 80)

      return () => {
        clearTimeout(timer)
        window.removeEventListener('keydown', handleKeyDown)
      }
    } else {
      document.body.style.overflow = originalBodyOverflow.current
      document.documentElement.style.overflow = originalHtmlOverflow.current
      window.scrollTo({ left: 0 })

      const fallback = normalDimensionsRef.current
      setDimensions({ width: fallback.width || 800, height: fallback.height || 540 })

      let rafId = 0
      const timer = setTimeout(() => {
        rafId = requestAnimationFrame(() => {
          if (containerRef.current) {
            const rect = containerRef.current.getBoundingClientRect()
            const w = Math.floor(rect.width) || containerRef.current.clientWidth || fallback.width || 800
            const h = Math.floor(rect.height) || containerRef.current.clientHeight || fallback.height || 540
            setDimensions({ width: w, height: h })
            normalDimensionsRef.current = { width: w, height: h }
            setTimeout(() => {
              fgRef.current?.zoomToFit?.(350, 45)
            }, 60)
          }
        })
      }, 50)

      return () => {
        clearTimeout(timer)
        cancelAnimationFrame(rafId)
      }
    }
  }, [isFullscreen, updateSize])

  useEffect(() => {
    return () => {
      document.body.style.overflow = originalBodyOverflow.current
      document.documentElement.style.overflow = originalHtmlOverflow.current
    }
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

  const maxPaperCount = useMemo(() => {
    const vals = Object.values(paperCountMap)
    return vals.length ? Math.max(...vals, 1) : 1
  }, [paperCountMap])

  // Thresholds for Medium+ and Strong filters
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

  // Strictly memoized graphData: NEVER depends on hover, selection, dimensions, or camera state
  const {
    graphData,
    topCollaborations,
    neighborMap,
    maxLinkWeight,
    topCountryIds,
  } = useMemo(() => {
    if (!countryData?.nodes || !countryData.nodes.length) {
      return {
        graphData: { nodes: [] as GraphNode[], links: [] as GraphLink[] },
        topCollaborations: [] as Array<{ source: string; target: string; weight: number }>,
        neighborMap: new Map<string, Set<string>>(),
        maxLinkWeight: 1,
        topCountryIds: new Set<string>(),
      }
    }

    let cutoff = 1
    if (filterMode === 'medium') cutoff = mediumThreshold
    if (filterMode === 'strong') cutoff = strongThreshold

    const validLinks = countryData.links.filter((l) => l.weight >= cutoff)
    const neighbors = new Map<string, Set<string>>()
    const degrees = new Map<string, number>()
    const connectedIds = new Set<string>()
    let maxW = 1

    validLinks.forEach((l) => {
      const s = getLinkId(l.source)
      const t = getLinkId(l.target)
      if (!s || !t) return
      const w = l.weight || 1
      if (w > maxW) maxW = w

      connectedIds.add(s)
      connectedIds.add(t)
      if (!neighbors.has(s)) neighbors.set(s, new Set())
      if (!neighbors.has(t)) neighbors.set(t, new Set())
      neighbors.get(s)!.add(t)
      neighbors.get(t)!.add(s)
      degrees.set(s, (degrees.get(s) || 0) + 1)
      degrees.set(t, (degrees.get(t) || 0) + 1)
    })

    const rawNodes = countryData.nodes.filter(
      (n) => filterMode === 'all' || connectedIds.has(n.id)
    )

    const links: GraphLink[] = validLinks.map((l) => ({
      source: getLinkId(l.source),
      target: getLinkId(l.target),
      weight: l.weight || 1,
    }))

    const communityMap = assignCountryCommunities(
      rawNodes.map((n) => n.id),
      links.map((l) => ({
        source: l.source as string,
        target: l.target as string,
        weight: l.weight,
      })),
      paperCountMap
    )

    const nodes: GraphNode[] = rawNodes
      .map((n) => {
        const paperCount = paperCountMap[n.id] || n.paper_count || 1
        const norm = Math.log(paperCount + 1) / Math.log(maxPaperCount + 1)
        const radiusScale = 0.75 + norm * 2.15
        const val = Math.pow(radiusScale, 3)
        const cluster = communityMap.get(n.id) ?? 0
        return {
          id: n.id,
          label: n.label || n.id,
          paperCount,
          collabCount: degrees.get(n.id) || 0,
          cluster,
          color: VOS_CLUSTER_COLORS[cluster % VOS_CLUSTER_COLORS.length],
          val,
          iso_a3: n.iso_a3,
        }
      })
      .sort((a, b) => b.paperCount - a.paperCount)

    const topIds = new Set(nodes.slice(0, 12).map((n) => n.id))

    const sortedCollabs = [...countryData.links]
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 10)
      .map((l) => ({
        source: getLinkId(l.source),
        target: getLinkId(l.target),
        weight: l.weight,
      }))

    return {
      graphData: { nodes, links },
      topCollaborations: sortedCollabs,
      neighborMap: neighbors,
      maxLinkWeight: maxW,
      topCountryIds: topIds,
    }
  }, [countryData, paperCountMap, maxPaperCount, filterMode, mediumThreshold, strongThreshold])

  // Reset initial-fit flag only when graphData itself changes
  useEffect(() => {
    hasInitialFitRef.current = false
  }, [graphData])

  // Configure gentle 3D force spacing once per graphData change (no continuous reheating)
  useEffect(() => {
    const fg = fgRef.current
    if (!fg || !graphData.nodes.length) return
    try {
      fg.d3Force('charge')?.strength(-95)
      fg.d3Force('link')
        ?.distance((link: any) => {
          const w = link.weight || 1
          return Math.max(38, 95 - Math.min(45, w * 5))
        })
        ?.strength(0.45)
    } catch {
      // ignore if force not initialized yet
    }
  }, [graphData])

  // Wire OrbitControls auto-rotation: pause while dragging, hovering a node, or inspecting a selection
  useEffect(() => {
    const fg = fgRef.current
    if (!fg || typeof fg.controls !== 'function') return
    const controls = fg.controls()
    if (!controls) return

    const shouldRotate =
      autoRotateEnabled && !isOrbitDragging && !hoveredNodeId && !activeNodeId
    controls.autoRotate = shouldRotate
    controls.autoRotateSpeed = 0.6
    controls.enableDamping = true
    controls.dampingFactor = 0.08
  }, [autoRotateEnabled, isOrbitDragging, hoveredNodeId, activeNodeId, graphData])

  // Listen to OrbitControls start/end so manual drag pauses auto-rotation cleanly
  useEffect(() => {
    const fg = fgRef.current
    if (!fg || typeof fg.controls !== 'function') return
    const controls = fg.controls()
    if (!controls || typeof controls.addEventListener !== 'function') return

    const onStart = () => setIsOrbitDragging(true)
    const onEnd = () => setIsOrbitDragging(false)
    controls.addEventListener('start', onStart)
    controls.addEventListener('end', onEnd)
    return () => {
      controls.removeEventListener('start', onStart)
      controls.removeEventListener('end', onEnd)
    }
  }, [graphData])

  // Lock all node coordinates in onEngineStop -> zero-jiggle static 3D structure
  const handleEngineStop = useCallback(() => {
    graphData.nodes.forEach((n) => {
      if (Number.isFinite(n.x)) n.fx = n.x
      if (Number.isFinite(n.y)) n.fy = n.y
      if (Number.isFinite(n.z)) n.fz = n.z
    })
    if (!hasInitialFitRef.current && !activeNodeRef.current && fgRef.current) {
      hasInitialFitRef.current = true
      fgRef.current.zoomToFit?.(450, 45)
    }
  }, [graphData])

  // Focus camera smoothly on a target node
  const focusCameraOnNode = useCallback((node: GraphNode) => {
    if (
      !fgRef.current ||
      typeof fgRef.current.cameraPosition !== 'function' ||
      !Number.isFinite(node.x) ||
      !Number.isFinite(node.y) ||
      !Number.isFinite(node.z)
    ) {
      return
    }
    const x = node.x || 0
    const y = node.y || 0
    const z = node.z || 0
    const dist = Math.hypot(x, y, z)
    const distRatio = dist > 0 ? 1 + 140 / dist : 1.8
    fgRef.current.cameraPosition(
      { x: x * distRatio, y: y * distRatio, z: z * distRatio },
      { x, y, z },
      700
    )
  }, [])

  const handleSelectNode = useCallback(
    (nodeId: string | null) => {
      setActiveNodeId(nodeId)
      if (onSelectCountry) onSelectCountry(nodeId)
      if (nodeId) {
        const node = graphData.nodes.find((n) => n.id === nodeId)
        if (node) focusCameraOnNode(node)
      }
    },
    [onSelectCountry, graphData.nodes, focusCameraOnNode]
  )

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!searchQuery.trim()) return
    const q = searchQuery.toLowerCase().trim()
    const match = graphData.nodes.find(
      (n) => n.id.toLowerCase().includes(q) || n.label.toLowerCase().includes(q)
    )
    if (match) {
      handleSelectNode(match.id)
    } else {
      toast.error(`No country matching "${searchQuery}" found in active graph.`)
    }
  }

  // Unlock coordinates, re-settle cleanly, and fit camera
  const handleReset = useCallback(() => {
    setActiveNodeId(null)
    setSearchQuery('')
    setFilterMode('all')
    if (onSelectCountry) onSelectCountry(null)
    graphData.nodes.forEach((n) => {
      n.fx = undefined
      n.fy = undefined
      n.fz = undefined
    })
    hasInitialFitRef.current = false
    if (fgRef.current) {
      fgRef.current.d3ReheatSimulation?.()
      setTimeout(() => {
        fgRef.current?.zoomToFit?.(450, 45)
      }, 250)
    }
  }, [onSelectCountry, graphData.nodes])

  const handleZoom = useCallback((factor: number) => {
    const fg = fgRef.current
    if (!fg || typeof fg.camera !== 'function' || typeof fg.cameraPosition !== 'function') return
    const cam = fg.camera()
    const controls = typeof fg.controls === 'function' ? fg.controls() : null
    const target = controls?.target || { x: 0, y: 0, z: 0 }
    const dx = cam.position.x - target.x
    const dy = cam.position.y - target.y
    const dz = cam.position.z - target.z
    fg.cameraPosition(
      {
        x: target.x + dx * factor,
        y: target.y + dy * factor,
        z: target.z + dz * factor,
      },
      target,
      280
    )
  }, [])

  // Export CSV Handler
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

  // Highlight helpers
  const isNodeHighlighted = useCallback(
    (nodeId: string) => {
      if (!activeNodeId) return true
      if (nodeId === activeNodeId) return true
      return Boolean(neighborMap.get(activeNodeId)?.has(nodeId))
    },
    [activeNodeId, neighborMap]
  )

  const isLinkHighlighted = useCallback(
    (sId: string, tId: string) => {
      if (!activeNodeId && !hoveredNodeId) return false
      const focusId = activeNodeId || hoveredNodeId
      return sId === focusId || tId === focusId
    },
    [activeNodeId, hoveredNodeId]
  )

  // Custom SpriteText labels above spheres for top countries, hovered, selected & collaborators
  const renderNodeLabelObject = useCallback(
    (node: any) => {
      const isSelected = activeNodeId === node.id
      const isHovered = hoveredNodeId === node.id
      const isNeighbor = activeNodeId ? neighborMap.get(activeNodeId)?.has(node.id) : false
      const isTop = topCountryIds.has(node.id)
      const isDimmed = Boolean(activeNodeId && !isSelected && !isNeighbor)

      if (isDimmed || (!isSelected && !isHovered && !isNeighbor && !isTop)) {
        return new THREE.Group()
      }

      try {
        const labelText = node.label || node.id || ''
        const sprite = new SpriteText(labelText)
        sprite.color = isSelected ? '#0369a1' : '#1e293b'
        sprite.textHeight = isSelected ? 4.4 : isTop ? 3.6 : 3.1
        sprite.fontWeight = isSelected || isTop ? '600' : '500'
        sprite.backgroundColor = 'rgba(255, 255, 255, 0.88)'
        sprite.padding = [1.5, 3]
        sprite.borderRadius = 3
        if (isSelected) {
          sprite.borderWidth = 0.5
          sprite.borderColor = '#0284c7'
        }

        const sphereRadius = Math.cbrt(node.val || 1) * 4.2
        sprite.position.set(0, sphereRadius + 3.2, 0)
        return sprite
      } catch {
        return new THREE.Group()
      }
    },
    [activeNodeId, hoveredNodeId, neighborMap, topCountryIds]
  )

  const selectedNodeInfo = useMemo(() => {
    if (!activeNodeId) return null
    const node = graphData.nodes.find((n) => n.id === activeNodeId)
    const neighbors = neighborMap.get(activeNodeId)
    return {
      name: activeNodeId,
      papers: node?.paperCount || paperCountMap[activeNodeId] || 0,
      collabCount: neighbors ? neighbors.size : 0,
    }
  }, [activeNodeId, graphData.nodes, neighborMap, paperCountMap])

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
              Stabilized 3D rotating co-authorship network — drag to orbit, scroll to zoom, click countries to inspect
            </p>
          </div>
        </div>

        {/* Compact Metrics Banner & Global Action Controls */}
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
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
              {graphData.nodes.length}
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
              {graphData.links.length}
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

          {onSwitchTo2D && (
            <button
              type="button"
              onClick={onSwitchTo2D}
              className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                isFullscreen
                  ? 'border-gray-200 bg-white text-slate-700 hover:bg-gray-50'
                  : 'border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700'
              }`}
              title="Switch to flat 2D view"
            >
              2D Flat
            </button>
          )}

          <button
            type="button"
            onClick={handleDownloadCSV}
            className="flex items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 hover:bg-sky-500/20 text-sky-600 dark:text-sky-400 px-3 py-1.5 text-xs font-semibold transition"
            title="Download collaboration network as CSV"
          >
            <ArrowDownTrayIcon className="h-3.5 w-3.5" />
            Export CSV
          </button>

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

      {/* ── 2. Controls Row: Search, Filters & Reset ── */}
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
            title={autoRotateEnabled ? 'Pause 3D rotation' : 'Resume 3D rotation'}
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
            title="Reset filters, camera and layout"
          >
            <ArrowPathIcon className="h-3.5 w-3.5" />
            Reset View
          </button>
        </div>
      </div>

      {/* ── 3. Main 3D Network Canvas & Sidebar Area ── */}
      <div
        className={
          isFullscreen
            ? 'relative flex flex-col lg:flex-row w-full flex-1 min-h-0 overflow-hidden bg-white'
            : 'relative flex flex-col xl:flex-row w-full min-h-[520px] max-w-full overflow-hidden'
        }
      >
        {/* Pure White (#FFFFFF) 3D Canvas Container */}
        <div
          ref={containerRef}
          style={{ backgroundColor: '#ffffff' }}
          className={`relative flex-1 min-w-0 bg-white overflow-hidden max-w-full ${
            isFullscreen ? 'h-full min-h-0' : 'min-h-[500px] h-[540px] xl:h-[580px]'
          }`}
        >
          {graphData.nodes.length > 0 ? (
            <div className="absolute inset-0 overflow-hidden bg-white" style={{ backgroundColor: '#ffffff' }}>
              <ForceGraph3D
                ref={fgRef}
                width={dimensions.width}
                height={dimensions.height}
                graphData={graphData}
                backgroundColor="#ffffff"
                nodeRelSize={4.2}
                nodeVal={(node: any) => node.val || 1}
                nodeResolution={24}
                nodeOpacity={0.96}
                nodeColor={(node: any) => {
                  if (!isNodeHighlighted(node.id)) return '#cbd5e1'
                  return node.color || '#0ea5e9'
                }}
                nodeThreeObjectExtend={true}
                nodeThreeObject={renderNodeLabelObject}
                linkWidth={(link: any) => {
                  const sId = getLinkId(link.source)
                  const tId = getLinkId(link.target)
                  const w = link.weight || 1
                  const base = 0.6 + (w / maxLinkWeight) * 2.4
                  if (activeNodeId && !isLinkHighlighted(sId, tId)) return 0.35
                  return isLinkHighlighted(sId, tId) ? base * 1.45 : base
                }}
                linkColor={(link: any) => {
                  const sId = getLinkId(link.source)
                  const tId = getLinkId(link.target)
                  if (isLinkHighlighted(sId, tId)) return '#0284c7'
                  if (activeNodeId) return '#e2e8f0'
                  const ratio = (link.weight || 1) / maxLinkWeight
                  return ratio > 0.5 ? '#64748b' : '#94a3b8'
                }}
                linkOpacity={0.75}
                onNodeClick={(node: any) => handleSelectNode(node?.id || null)}
                onNodeHover={(node: any) => setHoveredNodeId(node ? node.id : null)}
                onLinkHover={(link: any) => {
                  if (link) {
                    setHoveredLink({
                      source: getLinkId(link.source),
                      target: getLinkId(link.target),
                      weight: link.weight || 1,
                    })
                  } else {
                    setHoveredLink(null)
                  }
                }}
                onNodeDragEnd={(node: any) => {
                  node.fx = node.x
                  node.fy = node.y
                  node.fz = node.z
                }}
                warmupTicks={100}
                cooldownTicks={120}
                d3AlphaDecay={0.05}
                d3VelocityDecay={0.45}
                onEngineStop={handleEngineStop}
                enableNodeDrag={true}
              />
            </div>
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
              onClick={() => handleZoom(0.75)}
              title="Zoom In"
              className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-700 hover:bg-gray-100 hover:text-slate-900 transition"
            >
              <PlusIcon className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => handleZoom(1.33)}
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
              : 'w-full xl:w-72 border-t xl:border-t-0 xl:border-l border-gray-200 dark:border-slate-800/60 bg-gray-50/50 dark:bg-slate-900/50 p-4 flex flex-col justify-between overflow-y-auto max-h-[580px]'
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
