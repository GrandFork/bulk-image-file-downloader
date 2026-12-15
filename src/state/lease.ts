export class LeaseLost extends Error {
  constructor() {super('Catalog lease lost')}
}

interface Claim {
  expiresAt: number
  renew(): Promise<number>
  release(): Promise<void>
}

export async function withCatalogLease<T>(claim:Claim, work:(verify:()=>Promise<void>)=>Promise<T>):Promise<T> {
  let expiresAt=claim.expiresAt
  let renewing: Promise<void>|undefined
  let closed=false
  function check() {
    if (closed || !Number.isFinite(expiresAt) || Date.now()>=expiresAt) {
      closed=true
      throw new LeaseLost()
    }
  }
  async function verify() {
    check()
    renewing??=claim.renew().then(expiration=>{
      check()
      expiresAt=expiration
      check()
    }).catch(()=>{
      closed=true
      throw new LeaseLost()
    }).finally(()=>{renewing=undefined})
    await renewing
    check()
  }
  const timer=setInterval(()=>void verify().catch(()=>{}),20_000)
  timer.unref()
  try {
    await verify()
    const result=await work(verify)
    await verify()
    return result
  } finally {
    clearInterval(timer)
    if(renewing) await renewing.catch(()=>{})
    const release=!closed && Date.now()<expiresAt
    closed=true
    // A lost release acknowledgement is safe. The inert lock expires.
    if(release) await claim.release().catch(()=>{})
  }
}
