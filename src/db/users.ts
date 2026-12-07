import { db } from './index';
export interface UserSettings { max_mint_price_eth:string; max_gas_eth:string; quantity:number; priority_fee_gwei:number; }
export interface User { id:number; telegram_id:string; username:string|null; settings_json:string; created_at:string; }
/** Keep legacy SQLite column names to preserve existing database files and settings. */
export function getOrCreateUser(operatorId:string,username?:string):User{
 const existing=db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(operatorId) as User|undefined;
 if(existing){if(username&&existing.username!==username)db.prepare('UPDATE users SET username = ? WHERE telegram_id = ?').run(username,operatorId);return db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(operatorId) as User;}
 db.prepare('INSERT INTO users (telegram_id,username,settings_json) VALUES (?,?,?)').run(operatorId,username??null,'{}');
 return db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(operatorId) as User;
}
export function getUserSettings(operatorId:string,defaults:UserSettings):UserSettings{
 const row=db.prepare('SELECT settings_json FROM users WHERE telegram_id = ?').get(operatorId) as {settings_json:string}|undefined;
 if(!row)return defaults;
 try{const p=JSON.parse(row.settings_json) as Partial<UserSettings>;return {max_mint_price_eth:p.max_mint_price_eth??defaults.max_mint_price_eth,max_gas_eth:p.max_gas_eth??defaults.max_gas_eth,quantity:p.quantity??defaults.quantity,priority_fee_gwei:p.priority_fee_gwei??defaults.priority_fee_gwei};}catch{return defaults;}
}
export function updateUserSettings(operatorId:string,updates:Partial<UserSettings>,defaults:UserSettings):UserSettings{
 getOrCreateUser(operatorId,'CLI');const merged={...getUserSettings(operatorId,defaults),...updates};
 db.prepare('UPDATE users SET settings_json = ? WHERE telegram_id = ?').run(JSON.stringify(merged),operatorId);return merged;
}
