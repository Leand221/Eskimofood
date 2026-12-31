import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { RADIUS_COLOR_PALETTE } from '../lib/catalog';
import { formatBRL } from '../lib/delivery';
import type { DeliveryZone } from '../types';

interface DeliveryRadiusMapProps {
  mode: 'manager' | 'customer';
  storeLat?: number | null;
  storeLng?: number | null;
  customerLat?: number | null;
  customerLng?: number | null;
  customerAccuracyMeters?: number | null;
  zones: DeliveryZone[];
  previewRadiusKm?: number | null;
  heightClassName?: string;
  onStoreLocationChange?: (lat: number, lng: number) => void;
  onCustomerLocationChange?: (lat: number, lng: number) => void;
}

const FALLBACK_CENTER: [number, number] = [-23.55052, -46.633308];

function createStoreIcon(): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<div style="display:flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:9999px;background:#dc2626;color:#fff;border:3px solid #facc15;box-shadow:0 4px 12px rgba(0,0,0,0.3);font-weight:800;font-size:13px;font-family:sans-serif;">E</div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
  });
}

function createCustomerIcon(): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<div style="display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:9999px;background:#16a34a;color:#fff;border:3px solid #ffffff;box-shadow:0 4px 12px rgba(0,0,0,0.3);font-weight:800;font-size:12px;font-family:sans-serif;">C</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
}

export function DeliveryRadiusMap({
  mode,
  storeLat,
  storeLng,
  customerLat,
  customerLng,
  customerAccuracyMeters,
  zones,
  previewRadiusKm,
  heightClassName = 'h-[360px]',
  onStoreLocationChange,
  onCustomerLocationChange,
}: DeliveryRadiusMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const hasFittedInitialRef = useRef(false);
  const onStoreChangeRef = useRef(onStoreLocationChange);
  const onCustomerChangeRef = useRef(onCustomerLocationChange);

  onStoreChangeRef.current = onStoreLocationChange;
  onCustomerChangeRef.current = onCustomerLocationChange;

  const hasStore =
    typeof storeLat === 'number' &&
    Number.isFinite(storeLat) &&
    typeof storeLng === 'number' &&
    Number.isFinite(storeLng);

  const hasCustomer =
    typeof customerLat === 'number' &&
    Number.isFinite(customerLat) &&
    typeof customerLng === 'number' &&
    Number.isFinite(customerLng);

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const initialCenter: [number, number] = hasStore
      ? [storeLat as number, storeLng as number]
      : hasCustomer
        ? [customerLat as number, customerLng as number]
        : FALLBACK_CENTER;

    const map = L.map(el, {
      center: initialCenter,
      zoom: hasStore || hasCustomer ? 13 : 11,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap',
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (mode === 'manager' && onStoreChangeRef.current) {
        onStoreChangeRef.current(e.latlng.lat, e.latlng.lng);
      } else if (mode === 'customer' && onCustomerChangeRef.current) {
        onCustomerChangeRef.current(e.latlng.lat, e.latlng.lng);
      }
    });

    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 120);

    return () => {
      clearTimeout(timer);
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
      hasFittedInitialRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Sync markers, circular delivery rings, and bounds
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();

    const boundsList: L.LatLngBounds[] = [];

    if (hasStore) {
      const sLat = storeLat as number;
      const sLng = storeLng as number;

      // Sort descending so larger outer circles render underneath inner smaller ones
      const radiusZones = zones
        .filter((z) => z.active && typeof z.maxKm === 'number' && z.maxKm > 0)
        .sort((a, b) => (b.maxKm || 0) - (a.maxKm || 0));

      radiusZones.forEach((zone, idx) => {
        const radiusMeters = (zone.maxKm as number) * 1000;
        const color =
          zone.color || RADIUS_COLOR_PALETTE[idx % RADIUS_COLOR_PALETTE.length];
        const circle = L.circle([sLat, sLng], {
          radius: radiusMeters,
          color,
          fillColor: color,
          fillOpacity: mode === 'manager' ? 0.14 : 0.1,
          weight: 2,
        });
        circle.bindTooltip(
          `${zone.name} · até ${zone.maxKm} km · ${formatBRL(zone.fee)}`,
          { sticky: true }
        );
        circle.addTo(group);
        boundsList.push(circle.getBounds());
      });

      if (
        mode === 'manager' &&
        typeof previewRadiusKm === 'number' &&
        previewRadiusKm > 0
      ) {
        const previewCircle = L.circle([sLat, sLng], {
          radius: previewRadiusKm * 1000,
          color: '#111827',
          fillColor: '#facc15',
          fillOpacity: 0.12,
          weight: 2,
          dashArray: '6 6',
        });
        previewCircle.bindTooltip(`Prévia: raio ${previewRadiusKm} km`);
        previewCircle.addTo(group);
        boundsList.push(previewCircle.getBounds());
      }

      const storeMarker = L.marker([sLat, sLng], {
        icon: createStoreIcon(),
        draggable: mode === 'manager',
      });
      storeMarker.bindTooltip('Loja EskimóFood (Ponto Central)', {
        direction: 'top',
      });
      if (mode === 'manager') {
        storeMarker.on('dragend', () => {
          const pos = storeMarker.getLatLng();
          onStoreChangeRef.current?.(pos.lat, pos.lng);
        });
      }
      storeMarker.addTo(group);
    }

    if (hasCustomer) {
      const cLat = customerLat as number;
      const cLng = customerLng as number;

      if (
        mode === 'customer' &&
        typeof customerAccuracyMeters === 'number' &&
        Number.isFinite(customerAccuracyMeters) &&
        customerAccuracyMeters > 0
      ) {
        const ringColor =
          customerAccuracyMeters <= 30
            ? '#16a34a'
            : customerAccuracyMeters <= 100
              ? '#d97706'
              : '#dc2626';
        const accuracyCircle = L.circle([cLat, cLng], {
          radius: Math.min(customerAccuracyMeters, 1500),
          color: ringColor,
          fillColor: ringColor,
          fillOpacity: 0.14,
          weight: 1.5,
          dashArray: '4 4',
        });
        accuracyCircle.bindTooltip(
          `Margem estimada do GPS: ±${Math.round(customerAccuracyMeters)} m`
        );
        accuracyCircle.addTo(group);
      }

      if (hasStore) {
        L.polyline(
          [
            [storeLat as number, storeLng as number],
            [cLat, cLng],
          ],
          {
            color: '#dc2626',
            weight: 2,
            dashArray: '5 6',
            opacity: 0.8,
          }
        ).addTo(group);
      }

      const customerMarker = L.marker([cLat, cLng], {
        icon: createCustomerIcon(),
        draggable: mode === 'customer',
      });
      customerMarker.bindTooltip('Local da entrega (arraste para ajustar)', {
        direction: 'top',
      });
      if (mode === 'customer') {
        customerMarker.on('dragend', () => {
          const pos = customerMarker.getLatLng();
          onCustomerChangeRef.current?.(pos.lat, pos.lng);
        });
      }
      customerMarker.addTo(group);
    }

    if (mode === 'customer' && hasCustomer) {
      // Zoom closely around customer pin so street/house-level adjustment is effortless
      const targetZoom =
        typeof customerAccuracyMeters === 'number' && customerAccuracyMeters > 150
          ? 16
          : 18;
      if (!hasFittedInitialRef.current || map.getZoom() < 15) {
        map.setView([customerLat as number, customerLng as number], targetZoom);
      } else {
        map.panTo([customerLat as number, customerLng as number], { animate: true });
      }
      hasFittedInitialRef.current = true;
    } else if (boundsList.length > 0 && hasStore) {
      let combined = boundsList[0];
      for (let i = 1; i < boundsList.length; i++) {
        combined = combined.extend(boundsList[i]);
      }
      if (hasCustomer) {
        combined = combined.extend([customerLat as number, customerLng as number]);
      }
      map.fitBounds(combined, { padding: [24, 24], maxZoom: 15 });
      hasFittedInitialRef.current = true;
    } else if (hasStore && hasCustomer) {
      const pairBounds = L.latLngBounds(
        [storeLat as number, storeLng as number],
        [customerLat as number, customerLng as number]
      );
      map.fitBounds(pairBounds, { padding: [36, 36], maxZoom: 16 });
    } else if (hasStore) {
      map.setView([storeLat as number, storeLng as number], 14);
    } else if (hasCustomer) {
      map.setView([customerLat as number, customerLng as number], 17);
    }

    setTimeout(() => {
      map.invalidateSize();
    }, 60);
  }, [
    mode,
    hasStore,
    hasCustomer,
    storeLat,
    storeLng,
    customerLat,
    customerLng,
    customerAccuracyMeters,
    zones,
    previewRadiusKm,
  ]);

  function handleFocusCustomerPin() {
    if (!mapRef.current || !hasCustomer) return;
    mapRef.current.setView(
      [customerLat as number, customerLng as number],
      18,
      { animate: true }
    );
  }

  return (
    <div className="relative">
      <div
        ref={containerRef}
        className={`w-full ${heightClassName} rounded-2xl overflow-hidden border border-neutral-200 bg-neutral-100 relative z-0`}
      />
      {mode === 'customer' && hasCustomer && (
        <button
          type="button"
          onClick={handleFocusCustomerPin}
          className="absolute bottom-2.5 right-2.5 z-[400] px-2.5 py-1.5 bg-white/95 hover:bg-white border border-neutral-300 shadow-sm rounded-lg text-[11px] font-bold text-neutral-800 cursor-pointer"
        >
          Dar zoom na casa
        </button>
      )}
    </div>
  );
}
