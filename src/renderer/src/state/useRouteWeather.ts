import type { Settings } from '@core/config/schema'
import type { WeekPlan } from '@core/draft/weekPlan'
import type { DataBundle } from '@core/model/dataBundle'
import type { AirportWeather } from '@core/model/route'
import { routeAirports } from '@core/route/timing'
import { useEffect, useState } from 'react'
import { api } from '../bridge'
import { EMPTY_ROUTE_WEATHER, missingRouteAirports, routeWeatherFailed, routeWeatherLoaded, type KeyedRouteWeather } from './helpers'
import type { RouteWeatherState } from './types'

export interface RouteWeatherInput {
  readonly settings: Settings | null
  readonly bundle: DataBundle | null
  readonly weekPlan: WeekPlan | null
}

export interface RouteWeather {
  /** A mostani hét adatához tartozó útvonal-előrejelzés, a töltődő és a hibás repülőterekkel (a felületnek). */
  readonly routeWeather: RouteWeatherState
  /** Ugyanez csak az előrejelzésekkel (a motor bemenetének). */
  readonly routeSnapshotWeather: Readonly<Record<string, AirportWeather>>
}

/**
 * Az útvonal-repülőterek előrejelzése (refaktor-terv 5.6). Az effektje (E6) az indulás (E5) után, a késleltetett
 * újratervezés (E7) előtt következik.
 */
export function useRouteWeather({ settings, bundle, weekPlan }: RouteWeatherInput): RouteWeather {
  // Útvonal-időjárás (K27, SZB-19): az útvonalas igények repülőtereire külön kérés megy, a
  // bázisé a hét adatában van. Új adatletöltés (más `fetchedAt`) vagy hét után minden újra jön.
  const [routeWeather, setRouteWeather] = useState<KeyedRouteWeather>({ ...EMPTY_ROUTE_WEATHER, key: '' })
  const routeKey = bundle ? `${bundle.snapshot.weekStart}|${bundle.fetchedAt}` : ''
  const neededAirports = weekPlan && bundle?.snapshot.weekStart === weekPlan.weekStart ? routeAirports(weekPlan.requests, settings?.airport?.icaoCode).join(',') : ''
  useEffect(() => {
    if (!settings || !bundle || neededAirports === '') return
    const current = routeWeather.key === routeKey ? routeWeather : { ...EMPTY_ROUTE_WEATHER, key: routeKey }
    const missing = missingRouteAirports(current, neededAirports)
    if (missing.length === 0) return
    // Gépelés közben ne menjen kérés minden betűre.
    const timer = setTimeout(() => {
      setRouteWeather({ ...current, loading: [...current.loading, ...missing] })
      api.fetchRouteWeather(bundle.snapshot.weekStart, missing, settings).then(
        (r) => setRouteWeather((prev) => routeWeatherLoaded(prev, routeKey, missing, r)),
        (error: unknown) => setRouteWeather((prev) => routeWeatherFailed(prev, routeKey, missing, error)),
      )
    }, 500)
    return () => clearTimeout(timer)
  }, [settings, bundle, neededAirports, routeKey, routeWeather])
  const routeWeatherNow: RouteWeatherState = routeWeather.key === routeKey ? routeWeather : EMPTY_ROUTE_WEATHER
  const routeSnapshotWeather = routeWeather.key === routeKey ? routeWeather.weather : EMPTY_ROUTE_WEATHER.weather
  return { routeWeather: routeWeatherNow, routeSnapshotWeather }
}
