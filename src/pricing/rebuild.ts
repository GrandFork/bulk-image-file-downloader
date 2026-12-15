import type { Assignment } from '../model.ts'
import { integer, price, rebuildEvent } from './events.ts'

function originals(assignments:readonly Assignment[]) {
    const byHash=new Map<string,number>()
    for (const {evidence:{sha256,size}} of assignments) {
        if (!sha256 || !integer(size) || (byHash.has(sha256) && byHash.get(sha256)!==size))
            throw Error('Inconsistent original file evidence')
        byHash.set(sha256,size)
    }
    return byHash
}

export function existingSize(assignments:readonly Assignment[]) {
    return [...originals(assignments).values()].reduce((n,size)=>integer(n+size),0)
}

export function rebuildEstimate(existingBytes:number) {
    const event=rebuildEvent('estimate',existingBytes)
    return {existingBytes,maxMicroUsd:event?price([event]):0}
}

// Compare distinct content, independent of URLs, paths, shared slots and ZIP boundaries.
export function retainedBytes(previous:readonly Assignment[],current:readonly Assignment[]) {
    const before=originals(previous), after=originals(current)
    let bytes=0, retained=0
    for (const [hash,size] of before) {
        if (!after.has(hash)) continue
        if (after.get(hash)!==size) throw Error('Inconsistent original file evidence')
        bytes=integer(bytes+size)
        retained++
    }
    return retained===before.size && retained===after.size ? 0 : bytes
}
