"use client";

import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { LevelData } from "./Plan2D";

interface View3DProps {
  plotPointsMm: number[][];
  levels: LevelData[];
  columns?: Array<{ id: string; x_mm: number; y_mm: number; width_mm: number; depth_mm: number; levels: number[] }>;
}

export function View3D({ plotPointsMm, levels, columns = [] }: View3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [visibleLevels, setVisibleLevels] = useState<number[]>(() => levels.map((l) => l.level));

  useEffect(() => {
    setVisibleLevels(levels.map((l) => l.level));
  }, [levels]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const width = el.clientWidth || 720;
    const height = 460;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#F4F1EA");

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    el.innerHTML = "";
    el.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    // Lights
    const ambient = new THREE.AmbientLight(0xffffff, 0.72);
    scene.add(ambient);
    const sun = new THREE.DirectionalLight(0xfff8ee, 0.95);
    sun.position.set(14, 22, 16);
    sun.castShadow = true;
    scene.add(sun);

    // Plot bounds in metres
    const xs = plotPointsMm.map((p) => p[0] / 1000);
    const zs = plotPointsMm.map((p) => p[1] / 1000);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minZ = Math.min(...zs);
    const maxZ = Math.max(...zs);
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const pw = maxX - minX;
    const pd = maxZ - minZ;

    // Ground Plot Pad
    const plotGeo = new THREE.BoxGeometry(pw, 0.15, pd);
    const plotMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d4 });
    const plotMesh = new THREE.Mesh(plotGeo, plotMat);
    plotMesh.position.set(0, -0.075, 0);
    plotMesh.receiveShadow = true;
    scene.add(plotMesh);

    const extWallMat = new THREE.MeshStandardMaterial({ color: 0xfaf8f5 });
    const intWallMat = new THREE.MeshStandardMaterial({ color: 0xe2ddd5 });
    const slabMat = new THREE.MeshStandardMaterial({ color: 0xc9c1b5 });
    const colMat = new THREE.MeshStandardMaterial({ color: 0xb84a27 });

    for (const lvl of levels) {
      if (!visibleLevels.includes(lvl.level)) continue;
      const baseY = lvl.elevation_mm / 1000;
      const wallH = lvl.height_mm / 1000;

      // Floor / Roof Slab
      for (const r of lvl.rooms) {
        const rw = r.width_mm / 1000;
        const rd = r.depth_mm / 1000;
        const rx = r.x_mm / 1000 + rw / 2 - cx;
        const rz = -(r.y_mm / 1000 + rd / 2 - cz);
        const floorGeo = new THREE.BoxGeometry(rw, 0.12, rd);
        const floorMesh = new THREE.Mesh(floorGeo, slabMat);
        floorMesh.position.set(rx, baseY + 0.06, rz);
        scene.add(floorMesh);
      }

      // Walls
      for (const w of lvl.walls) {
        const x1 = w.x1_mm / 1000 - cx;
        const z1 = -(w.y1_mm / 1000 - cz);
        const x2 = w.x2_mm / 1000 - cx;
        const z2 = -(w.y2_mm / 1000 - cz);
        const len = Math.hypot(x2 - x1, z2 - z1);
        if (len < 0.05) continue;
        const thick = w.thickness_mm / 1000;
        const angle = Math.atan2(z2 - z1, x2 - x1);

        const wallGeo = new THREE.BoxGeometry(len, wallH, thick);
        const wallMesh = new THREE.Mesh(wallGeo, w.is_external ? extWallMat : intWallMat);
        wallMesh.position.set((x1 + x2) / 2, baseY + wallH / 2, (z1 + z2) / 2);
        wallMesh.rotation.y = -angle;
        wallMesh.castShadow = true;
        wallMesh.receiveShadow = true;
        scene.add(wallMesh);
      }

      // Columns
      for (const col of columns) {
        if (!col.levels.includes(lvl.level)) continue;
        const colGeo = new THREE.BoxGeometry(col.width_mm / 1000, wallH, col.depth_mm / 1000);
        const colMesh = new THREE.Mesh(colGeo, colMat);
        colMesh.position.set(col.x_mm / 1000 - cx, baseY + wallH / 2, -(col.y_mm / 1000 - cz));
        scene.add(colMesh);
      }
    }

    camera.position.set(pw * 1.15, Math.max(pw, pd) * 0.95, pd * 1.15);
    controls.target.set(0, 1.5, 0);
    controls.update();

    let animId = 0;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const onResize = () => {
      if (!el) return;
      const nw = el.clientWidth || 720;
      camera.aspect = nw / height;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, height);
    };
    window.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener("resize", onResize);
      controls.dispose();
      renderer.dispose();
    };
  }, [plotPointsMm, levels, columns, visibleLevels]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {levels.map((l) => {
            const active = visibleLevels.includes(l.level);
            return (
              <button
                key={l.level}
                type="button"
                className={`btn btn-sm ${active ? "btn-primary" : "btn-secondary"}`}
                onClick={() =>
                  setVisibleLevels((prev) =>
                    prev.includes(l.level) ? prev.filter((x) => x !== l.level) : [...prev, l.level]
                  )
                }
              >
                {l.name}
              </button>
            );
          })}
        </div>
        <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
          Drag to orbit · Scroll to zoom · Right-drag to pan
        </span>
      </div>
      <div
        ref={containerRef}
        style={{
          width: "100%",
          height: 460,
          borderRadius: 8,
          overflow: "hidden",
          border: "1px solid var(--border)",
        }}
      />
    </div>
  );
}
