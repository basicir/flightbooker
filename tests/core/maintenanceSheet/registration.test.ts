import { describe, expect, it } from 'vitest'
import {
  looksLikeRegistration,
  matchRegistration,
  normalizeRegistration,
  registrationAlphabet,
  registrationCertain,
  registrationDistance,
} from '../../../src/core/maintenanceSheet/registration'

// Szintetikus flotta; a lajstromjelek kitaláltak.
const FLEET = ['HA-XAB', 'HA-XAC', 'HA-XBI', 'HA-XBJ', 'HA-XJA', 'HA-XIY', 'HA-XPC'].map((callSign) => ({ id: `id-${callSign}`, callSign }))

describe('lajstromjel illesztése a flottához (ERF-04)', () => {
  it('normalizál: kötőjel, kis- és nagybetű, ékezet és a jellegzetes OCR-jelek', () => {
    expect(normalizeRegistration('ha-xab')).toBe('HAXAB')
    expect(normalizeRegistration('HA: XB)')).toBe('HAXBJ')
    expect(normalizeRegistration('HA-XB|')).toBe('HAXBI')
  })

  it('a hasonló alakú jelek cseréje olcsóbb', () => {
    expect(registrationDistance('HA-X8C', 'HA-XBC')).toBeCloseTo(0.4)
    expect(registrationDistance('HA-XQC', 'HA-XPC')).toBe(1)
  })

  it('pontos és OCR-hibás olvasatot is a jó géphez rendel', () => {
    expect(matchRegistration('HA-XAB', FLEET)?.aircraft.callSign).toBe('HA-XAB')
    expect(matchRegistration('HA-XIA', FLEET)?.aircraft.callSign).toBe('HA-XJA')
    expect(matchRegistration('HA-XAAB', FLEET)?.aircraft.callSign).toBe('HA-XAB')
  })

  it('egy tetszőleges betű cseréjével nem rendel másik géphez (flottán kívüli gép)', () => {
    expect(matchRegistration('HA-XQC', FLEET)).toBeUndefined()
    expect(matchRegistration('HA-XAZ', FLEET)).toBeUndefined()
  })

  it('biztos csak a pontos, vagy betű–szám tévesztésben eltérő olvasat; a két betű tévesztése másik gép is lehet (HJ-006, HJ-007)', () => {
    expect(registrationCertain('HA-XAB', 'HA-XAB')).toBe(true)
    expect(registrationCertain('ha xab', 'HA-XAB')).toBe(true)
    expect(registrationCertain('HA-XA8', 'HA-XAB')).toBe(true)
    expect(registrationCertain('HA-X0E', 'HA-XOE')).toBe(true)
    // Két betű: a flottán kívüli HA-XQE nem a HA-XOE, a HA-XIA nem feltétlenül a HA-XJA.
    expect(registrationCertain('HA-XQE', 'HA-XOE')).toBe(false)
    expect(registrationCertain('HA-XIA', 'HA-XJA')).toBe(false)
    // Kimaradt vagy betoldott jel (a szűkített olvasat a flottán kívüli betűt kihagyja: „HA-DE”).
    expect(registrationCertain('HA-XE', 'HA-XPE')).toBe(false)
    expect(registrationCertain('HA-XAAB', 'HA-XAB')).toBe(false)
  })

  it('kétértelmű olvasatnál nem dönt', () => {
    // „HA-XB” után hiányzik egy jel: HA-XBI és HA-XBJ is lehet.
    expect(matchRegistration('HA-XB', FLEET)).toBeUndefined()
  })

  it('a táblázat kisbetűs szavai nem lajstromok', () => {
    expect(looksLikeRegistration('HA-XAB')).toBe(true)
    expect(looksLikeRegistration('HA-XBt')).toBe(true)
    expect(looksLikeRegistration('Kedd')).toBe(false)
    expect(looksLikeRegistration('Cessna')).toBe(false)
    expect(looksLikeRegistration('PA-28')).toBe(false)
  })

  it('az OCR karakterkészlete a flotta jeleiből áll', () => {
    expect(registrationAlphabet(FLEET)).toBe('-ABCHIJPXY')
    expect(registrationAlphabet([])).toContain('Z')
  })
})
