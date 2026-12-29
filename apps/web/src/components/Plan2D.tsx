"use client";

import React from "react";

export interface RoomData {
  id: string;
  label: string;
  type: string;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  depth_mm: number;
  zone?: string;
  vastu_score?: number;
  vastu_reason?: string;
}

export interface WallData {
  id: string;
  x1_mm: number;
  y1_mm: number;
  x2_mm: number;
  y2_mm: number;
  thickness_mm: number;
  is_external: boolean;
}

export interface OpeningData {
  id: string;
  wall_id: string;
  kind: "door" | "window";
  offset_mm: number;
  width_mm: number;
  height_mm: number;
  sill_mm: number;
}

export interface LevelData {
  level: number;
  name: string;
  elevation_mm: number;
  height_mm: number;
  rooms: RoomData[];
  walls: WallData[];
  openings: OpeningData[];
}

interface Plan2DProps {
  plotPointsMm: number[][];
  roadSide: string;
  buildableBoxMm: { x_mm: number; y_mm: number; width_mm: number; depth_mm: number };
  level: LevelData;
  selectedWallId?: string | null;
  onSelectWall?: (wall: WallData) => void;
  columns?: Array<{ id: string; x_mm: number; y_mm: number; width_mm: number; depth_mm: number }>;
  compact?: boolean;
}

const ROOM_FILLS: Record<string, string> = {
  living: "#F4EFE6",
  kitchen: "#FBECE5",
  bedroom: "#EBF2F7",
  bathroom: "#E8F4F0",
  pooja: "#FEF5E1",
  staircase: "#ECEAE4",
  stilt: "#E5E7EB",
};

export function Plan2D({
  plotPointsMm,
  roadSide,
  buildableBoxMm,
  level,
  selectedWallId,
  onSelectWall,
  columns,
  compact = false,
}: Plan2DProps) {
  const xs = plotPointsMm.map((p) => p[0]);
  const ys = plotPointsMm.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);
  const plotW = Math.max(maxX - minX, 1000);
  const plotD = Math.max(maxY - minY, 1000);

  const pad = compact ? 700 : 1400;
  const vbX = minX - pad;
  const vbY = minY - pad;
  const vbW = plotW + pad * 2;
  const vbH = plotD + pad * 2;

  // Flip Y in SVG so North (+Y) is at the top
  const toSvgY = (yMm: number) => maxY + minY - yMm;

  return (
    <svg
      viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
      style={{
        width: "100%",
        height: compact ? 200 : 480,
        background: "#FCFBF8",
        borderRadius: 8,
        border: "1px solid var(--border)",
        display: "block",
      }}
    >
      {/* Plot Boundary */}
      <rect
        x={minX}
        y={minY}
        width={plotW}
        height={plotD}
        fill="#F4F1EA"
        stroke="#8C8375"
        strokeWidth={compact ? 60 : 45}
      />

      {/* Road Side Banner */}
      {!compact && (
        <g>
          {roadSide === "south" && (
            <text
              x={minX + plotW / 2}
              y={maxY + 750}
              textAnchor="middle"
              fontSize={360}
              fontWeight={700}
              fill="#B84A27"
            >
              ▲ ROAD (SOUTH) ▲
            </text>
          )}
          {roadSide === "north" && (
            <text
              x={minX + plotW / 2}
              y={minY - 450}
              textAnchor="middle"
              fontSize={360}
              fontWeight={700}
              fill="#B84A27"
            >
              ▼ ROAD (NORTH) ▼
            </text>
          )}
          {roadSide === "east" && (
            <text
              x={maxX + 650}
              y={minY + plotD / 2}
              textAnchor="middle"
              fontSize={360}
              fontWeight={700}
              fill="#B84A27"
              transform={`rotate(-90 ${maxX + 650} ${minY + plotD / 2})`}
            >
              ROAD (EAST)
            </text>
          )}
          {roadSide === "west" && (
            <text
              x={minX - 650}
              y={minY + plotD / 2}
              textAnchor="middle"
              fontSize={360}
              fontWeight={700}
              fill="#B84A27"
              transform={`rotate(-90 ${minX - 650} ${minY + plotD / 2})`}
            >
              ROAD (WEST)
            </text>
          )}
        </g>
      )}

      {/* Buildable Setback Dashed Outline */}
      <rect
        x={buildableBoxMm.x_mm}
        y={toSvgY(buildableBoxMm.y_mm + buildableBoxMm.depth_mm)}
        width={buildableBoxMm.width_mm}
        height={buildableBoxMm.depth_mm}
        fill="none"
        stroke="#A8A29E"
        strokeDasharray="160 120"
        strokeWidth={30}
      />

      {/* Rooms */}
      {level.rooms.map((r) => {
        const sy = toSvgY(r.y_mm + r.depth_mm);
        const areaSqft = ((r.width_mm * r.depth_mm) / 92903.04).toFixed(0);
        return (
          <g key={r.id}>
            <rect
              x={r.x_mm}
              y={sy}
              width={r.width_mm}
              height={r.depth_mm}
              fill={ROOM_FILLS[r.type] || "#F5F5F4"}
              stroke="#D6D3CD"
              strokeWidth={20}
            />
            {!compact && (
              <>
                <text
                  x={r.x_mm + r.width_mm / 2}
                  y={sy + r.depth_mm / 2 - 140}
                  textAnchor="middle"
                  fontSize={290}
                  fontWeight={700}
                  fill="#171A1F"
                >
                  {r.label}
                </text>
                <text
                  x={r.x_mm + r.width_mm / 2}
                  y={sy + r.depth_mm / 2 + 200}
                  textAnchor="middle"
                  fontSize={230}
                  fill="#57534E"
                >
                  {(r.width_mm / 1000).toFixed(1)}m × {(r.depth_mm / 1000).toFixed(1)}m ({areaSqft} sf)
                </text>
                {r.zone && (
                  <text
                    x={r.x_mm + r.width_mm / 2}
                    y={sy + r.depth_mm / 2 + 520}
                    textAnchor="middle"
                    fontSize={210}
                    fontWeight={600}
                    fill={(r.vastu_score ?? 80) >= 75 ? "#1F6F50" : "#B45309"}
                  >
                    {r.zone} · Vastu {r.vastu_score ?? "-"}
                  </text>
                )}
              </>
            )}
          </g>
        );
      })}

      {/* Walls */}
      {level.walls.map((w) => {
        const isSelected = selectedWallId === w.id;
        const canSelect = Boolean(onSelectWall && !w.is_external);
        return (
          <line
            key={w.id}
            x1={w.x1_mm}
            y1={toSvgY(w.y1_mm)}
            x2={w.x2_mm}
            y2={toSvgY(w.y2_mm)}
            stroke={isSelected ? "#B84A27" : "#1F2937"}
            strokeWidth={isSelected ? 220 : w.is_external ? 180 : 110}
            strokeLinecap="square"
            style={{ cursor: canSelect ? "pointer" : "default" }}
            onClick={() => {
              if (canSelect && onSelectWall) onSelectWall(w);
            }}
          />
        );
      })}

      {/* Structural Columns Overlay */}
      {columns &&
        columns.map((c) => (
          <rect
            key={c.id}
            x={c.x_mm - c.width_mm / 2}
            y={toSvgY(c.y_mm) - c.depth_mm / 2}
            width={c.width_mm}
            height={c.depth_mm}
            fill="#B84A27"
            stroke="#171A1F"
            strokeWidth={25}
          />
        ))}

      {/* Compass North Indicator */}
      {!compact && (
        <g transform={`translate(${maxX + 650}, ${minY + 350})`}>
          <circle cx={0} cy={0} r={340} fill="#FFFFFF" stroke="#C9C1B5" strokeWidth={30} />
          <text x={0} y={-80} textAnchor="middle" fontSize={260} fontWeight={800} fill="#B84A27">
            N
          </text>
          <text x={0} y={200} textAnchor="middle" fontSize={240} fontWeight={700} fill="#171A1F">
            ▲
          </text>
        </g>
      )}
    </svg>
  );
}
