'use strict';

function rows(catalog, name, visible, kind) {
    if (kind === 'SCHEMATA') return visible.map(SCHEMA_NAME => ({CATALOG_NAME:'def',SCHEMA_NAME,
        DEFAULT_CHARACTER_SET_NAME:'utf8mb4',DEFAULT_COLLATION_NAME:'utf8mb4_bin'}));
    if (!['TABLES','COLUMNS','STATISTICS','TABLE_CONSTRAINTS','KEY_COLUMN_USAGE'].includes(kind)) {
        throw Error('Unsupported INFORMATION_SCHEMA table');
    }
    const output = [];
    for (const table of Object.values(catalog._tables)) {
        const common = {TABLE_CATALOG:'def',TABLE_SCHEMA:name,TABLE_NAME:table.name};
        if (kind === 'TABLES') {
            output.push({...common,TABLE_TYPE:'BASE TABLE',ENGINE:'SafeDB',ROW_FORMAT:'Columnar',
                AUTO_INCREMENT:table.columns.some(c=>c.autoIncrement)?table._nextRowid:null});
            continue;
        }
        const indexes = catalog.getTableIndexes(table.name).map(index=>({
            name:index.name, unique:index.unique, columns:index.columns.map(c=>c.name)
        }));
        for (const c of table.constraints) if (c.type === 'unique') {
            indexes.push({name:'unique_'+c.columns.join('_'),unique:true,columns:c.columns});
        }
        if (!table.autoRowid) indexes.unshift({name:'PRIMARY',unique:true,columns:table.primaryKey});
        if (kind === 'COLUMNS') {
            table.columns.forEach((c,i) => {
                const key = indexes.find(index=>index.columns.includes(c.name));
                output.push({...common,COLUMN_NAME:c.name,ORDINAL_POSITION:i+1,
                    COLUMN_DEFAULT:c.defaultValue ?? null,IS_NULLABLE:c.notNull || table.primaryKey.includes(c.name)?'NO':'YES',
                    DATA_TYPE:c.type.toLowerCase().split('(')[0],COLUMN_TYPE:c.type.toLowerCase(),
                    COLUMN_KEY:!key?'':key.name==='PRIMARY'?'PRI':key.unique?'UNI':'MUL',
                    EXTRA:c.autoIncrement?'auto_increment':'',CHARACTER_MAXIMUM_LENGTH:c.length ?? null});
            });
            continue;
        }
        for (const index of indexes) {
            if (kind === 'STATISTICS') index.columns.forEach((column,i)=>output.push({
                ...common,INDEX_SCHEMA:name,INDEX_NAME:index.name,NON_UNIQUE:index.unique?0:1,
                SEQ_IN_INDEX:i+1,COLUMN_NAME:column,INDEX_TYPE:'SORTED'
            }));
            else if (index.unique) {
                const fields = {...common,CONSTRAINT_SCHEMA:name,CONSTRAINT_NAME:index.name};
                if (kind === 'TABLE_CONSTRAINTS') output.push({...fields,CONSTRAINT_TYPE:index.name==='PRIMARY'?'PRIMARY KEY':'UNIQUE'});
                else index.columns.forEach((column,i)=>output.push({...fields,COLUMN_NAME:column,ORDINAL_POSITION:i+1}));
            }
        }
    }
    return output;
}
module.exports = {rows};
