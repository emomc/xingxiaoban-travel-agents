'use strict';
// User selected this public, low-volume demonstration source after reading its
// policy. Only public provider-backed venue names go here, never school/home
// addresses. One process-wide queue limits ALL geocoder/router requests to <1/s.
const {createHash}=require('node:crypto');
const ATTRIBUTION='© OpenStreetMap contributors / OSRM；驾车路线参考，不含实时路况，不代表大巴可通行。地图纠错：https://www.openstreetmap.org/fixthemap';
const POLICY='https://operations.osmfoundation.org/policies/nominatim/';
let queue=Promise.resolve(),lastRequest=0;
async function serial(work){const next=queue.catch(()=>{}).then(async()=>{const delay=Math.max(0,1100-(Date.now()-lastRequest));if(delay)await new Promise(r=>setTimeout(r,delay));lastRequest=Date.now();return work();});queue=next.catch(()=>{});return next;}
const validName=x=>typeof x==='string'&&x.trim().length>=2&&x.trim().length<=100&&!/[<>\r\n@]|\d{5}|密码|电话|身份证|我家|宿舍|家住/.test(x);
const norm=x=>String(x||'').replace(/[\s·（）()]/g,'').replace(/市$/,'');
function config(env=process.env){const engine=env.EMC_GEOCODER_ENGINE||'nominatim',geocoder=env.EMC_GEOCODER_URL||(engine==='photon'?'https://photon.komoot.io/api/':'https://nominatim.openstreetmap.org/search'),router=env.EMC_ROUTER_URL||'https://router.project-osrm.org/route/v1/driving/';let safe=false;try{safe=['nominatim','photon'].includes(engine)&&[geocoder,router].every(raw=>{const u=new URL(raw);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash;});}catch{}return {enabled:safe&&env.EMC_MAP_USAGE==='noncommercial_education'&&env.EMC_MAP_POLICY_ACKNOWLEDGED==='true',engine,geocoder,router,userAgent:'EMCStudyTravel/0.18 (+https://www.emomc.cn)',referer:'https://www.emomc.cn/',policy:engine==='photon'?'https://github.com/komoot/photon#demo-server':POLICY};}
async function json(url,settings,fetcher){
 if(!/^https:\/\//.test(url))throw new Error('MAP_HTTPS_REQUIRED');
 return serial(async()=>{const response=await fetcher(url,{headers:{'User-Agent':settings.userAgent,Referer:settings.referer,Accept:'application/json'},signal:AbortSignal.timeout(6500),redirect:'error'});if(!response.ok)throw new Error(response.status===429?'MAP_RATE_LIMITED':'MAP_SOURCE_UNAVAILABLE');const raw=await response.text();if(raw.length>262144)throw new Error('MAP_RESPONSE_TOO_LARGE');return JSON.parse(raw);});
}
function selectLocation(raw,{name,city}){
 if(!Array.isArray(raw))return {status:'unavailable',reason:'invalid_geocoder_response'};
 const places=raw.filter(p=>{
  if(['bus_stop','platform','stop_position','subway_entrance','tram_stop'].includes(p.type)||p.category==='public_transport'||p.class==='public_transport')return false;
  const names=[p.name,p.namedetails?.name,p.namedetails?.['name:zh'],p.namedetails?.['official_name:zh']].filter(Boolean);
  const match=names.some(n=>norm(n)===norm(name)),cityMatch=String(p.display_name||'').includes(city.replace(/市$/,''))||Object.values(p.address||{}).some(x=>typeof x==='string'&&norm(x)===norm(city));
  return match&&cityMatch&&['node','way','relation'].includes(p.osm_type)&&/^\d+$/.test(String(p.osm_id))&&Number.isFinite(Number(p.lat))&&Number.isFinite(Number(p.lon))&&Number(p.lat)>=17&&Number(p.lat)<=54&&Number(p.lon)>=73&&Number(p.lon)<=135;
 });
 let unique=[...new Map(places.map(p=>[p.osm_type+':'+p.osm_id,p])).values()];
 // OSM can represent the same facility as a POI and a building. Merge only
 // when source Wikidata identity agrees AND points lie within 150 metres;
 // same-named old/new branches across the city remain ambiguous.
 if(unique.length>1&&unique.every(p=>/^Q\d+$/.test(p.extratags?.wikidata||'')&&p.extratags.wikidata===unique[0].extratags.wikidata)){
  const first=unique[0],near=unique.every(p=>Math.hypot((Number(p.lat)-Number(first.lat))*111000,(Number(p.lon)-Number(first.lon))*111000*Math.cos(Number(first.lat)*Math.PI/180))<=150);
  if(near)unique=[unique.find(p=>['tourism','amenity','historic'].includes(p.category||p.class))||first];
 }
 if(unique.length>1&&new Set(unique.map(p=>p.extratags?.wikidata).filter(Boolean)).size<=1){
  const containers=unique.filter(area=>{
   if(!['way','relation'].includes(area.osm_type)||!Array.isArray(area.boundingbox)||area.boundingbox.length!==4)return false;
   const [south,north,west,east]=area.boundingbox.map(Number);if(![south,north,west,east].every(Number.isFinite)||north<south||east<west||Math.hypot((north-south)*111000,(east-west)*111000*Math.cos(south*Math.PI/180))>500)return false;
   return unique.every(p=>Number(p.lat)>=south&&Number(p.lat)<=north&&Number(p.lon)>=west&&Number(p.lon)<=east);
  });
  if(containers.length===1)unique=containers;
 }
 if(unique.length!==1)return {status:unique.length?'ambiguous':'unavailable',reason:unique.length?'multiple_exact_name_matches':'no_exact_name_city_match',candidateCount:unique.length,candidates:unique.map(p=>({name:p.name||name,address:p.display_name||'',osmType:p.osm_type,osmId:p.osm_id,url:'https://www.openstreetmap.org/'+p.osm_type+'/'+p.osm_id}))};
 const p=unique[0];return {status:'resolved',name,city,lat:Number(p.lat),lon:Number(p.lon),osmType:p.osm_type,osmId:p.osm_id,address:String(p.display_name||''),source:'OpenStreetMap/Nominatim',url:'https://www.openstreetmap.org/'+({node:'node',way:'way',relation:'relation'}[p.osm_type]||'node')+'/'+p.osm_id};
}
function selectPhotonLocation(raw,options){
 if(!Array.isArray(raw?.features))return {status:'unavailable',reason:'invalid_geocoder_response'};
 const rows=raw.features.filter(f=>{const p=f.properties||{},cityNames=[p.city,p.county].filter(x=>typeof x==='string').map(x=>x.split(/[ ,，]/)[0]);return f.geometry?.type==='Point'&&Array.isArray(f.geometry.coordinates)&&f.geometry.coordinates.length===2&&String(p.countrycode).toUpperCase()==='CN'&&cityNames.some(x=>norm(x)===norm(options.city));}).map(f=>{
  const p=f.properties,b=p.extent;return {name:p.name,osm_type:{N:'node',W:'way',R:'relation'}[p.osm_type],osm_id:p.osm_id,category:p.osm_key,type:p.osm_value,lat:f.geometry.coordinates[1],lon:f.geometry.coordinates[0],display_name:[p.name,p.street,p.city,p.county,p.state,p.country].filter(Boolean).join('，'),address:{city:p.city,county:p.county},...(Array.isArray(b)&&b.length===4?{boundingbox:[b[3],b[1],b[0],b[2]]}:{}),extratags:p.extra||{}};
 });
 const selected=selectLocation(rows,options);if(selected.status==='resolved')selected.source='OpenStreetMap/Photon';return selected;
}
class OsmRouting{
 constructor({db,settings=config(),fetcher=fetch,now=Date.now}={}){this.db=db;this.settings=settings;this.fetcher=fetcher;this.now=now;db.exec('CREATE TABLE IF NOT EXISTS public_map_cache(cache_key TEXT PRIMARY KEY,expires INTEGER NOT NULL,payload TEXT NOT NULL)');}
 async cached(key,ttl,work){const hash=createHash('sha256').update(key).digest('hex'),row=this.db.prepare('SELECT payload FROM public_map_cache WHERE cache_key=? AND expires>?').get(hash,this.now());if(row)return {...JSON.parse(row.payload),cached:true};const value=await work();if(['resolved','reference','unavailable','ambiguous'].includes(value.status))this.db.prepare('INSERT INTO public_map_cache VALUES(?,?,?) ON CONFLICT(cache_key) DO UPDATE SET expires=excluded.expires,payload=excluded.payload').run(hash,this.now()+(['resolved','reference'].includes(value.status)?ttl:3600000),JSON.stringify(value));return value;}
 async location(name,city){
  if(!this.settings.enabled)return {status:'unavailable',reason:'map_usage_not_configured'};
  if(!validName(name)||!validName(city))return {status:'unavailable',reason:'public_venue_name_required'};
  return this.cached('place:v5:'+String(this.settings.engine||'nominatim')+':'+this.settings.geocoder+':'+city+':'+name,7*86400000,async()=>{const u=new URL(this.settings.geocoder);u.searchParams.set('q',city+' '+name);u.searchParams.set('limit','5');if(this.settings.engine==='photon'){u.searchParams.set('countrycode','CN');u.searchParams.set('dedupe','0');}else{u.searchParams.set('format','jsonv2');u.searchParams.set('countrycodes','cn');u.searchParams.set('addressdetails','1');u.searchParams.set('namedetails','1');u.searchParams.set('extratags','1');u.searchParams.set('accept-language','zh-CN');}const raw=await json(u.href,this.settings,this.fetcher),selected=this.settings.engine==='photon'?selectPhotonLocation(raw,{name,city}):selectLocation(raw,{name,city});return {...selected,name,city,queriedAt:new Date(this.now()).toISOString()};});
 }
 async route({from,to,city,publicVenueNames=[]}){
  if(!publicVenueNames.includes(from)||!publicVenueNames.includes(to))return {status:'pending',reason:'provider_backed_public_venues_required',attribution:ATTRIBUTION};
  try{
   const a=await this.location(from,city),b=await this.location(to,city);if(a.status!=='resolved'||b.status!=='resolved')return {status:'pending',reason:a.status==='ambiguous'||b.status==='ambiguous'?'location_ambiguous':'location_unresolved',fromLocation:a,toLocation:b,attribution:ATTRIBUTION};
   return this.cached('route:'+this.settings.router+':'+a.lon+','+a.lat+';'+b.lon+','+b.lat,3600000,async()=>{
    const u=new URL(this.settings.router.replace(/\/?$/,'/')+a.lon+','+a.lat+';'+b.lon+','+b.lat);u.searchParams.set('overview','false');u.searchParams.set('steps','false');const raw=await json(u.href,this.settings,this.fetcher),route=raw.routes?.[0];
    if(raw.code!=='Ok'||!Number.isFinite(route?.duration)||route.duration<=0||!Number.isFinite(route.distance)||route.distance<0||!Array.isArray(raw.waypoints)||raw.waypoints.length!==2||raw.waypoints.some(p=>!Number.isFinite(p.distance)||p.distance>500))return {status:'pending',reason:'route_or_road_snap_unresolved',attribution:ATTRIBUTION};
    return {status:'reference',from,to,city,mode:'driving_reference',durationSeconds:route.duration,distanceMeters:route.distance,fromLocation:a,toLocation:b,queriedAt:new Date(this.now()).toISOString(),sourceUrl:u.href,navigationUrl:'https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route='+a.lat+'%2C'+a.lon+'%3B'+b.lat+'%2C'+b.lon,trafficAware:false,groupVehicleAccessConfirmed:false,attribution:ATTRIBUTION};
   });
  }catch(error){return {status:'pending',reason:/MAP_RATE_LIMITED/.test(error.message)?'map_rate_limited':'map_source_unavailable',attribution:ATTRIBUTION};}
 }
}
module.exports={OsmRouting,selectLocation,selectPhotonLocation,config,ATTRIBUTION,POLICY};
