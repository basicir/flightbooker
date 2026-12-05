import { describeViolation, observeInvariants } from '../src/core/engine/pipeline/invariants'

/**
 * A motor invariánsai (refaktor-terv 3.4) minden tesztben, minden motorhívás minden szakasza után ellenőrizve: ha egy
 * igény két helyen van, a futás végén sehol, vagy az elhelyezés és a kontextus eltér, a motorhívás hibát dob.
 */
observeInvariants((stage, violations) => {
  throw new Error(`A motor invariánsa sérült – ${violations.map((v) => describeViolation(stage, v)).join('; ')}`)
})
