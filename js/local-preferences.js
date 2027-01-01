// Access to the storage object itself can throw in restricted Android WebViews.
// Keep writes strict so callers never report a successful save on quota failure.
(function(root){
    'use strict';
    const storage=Object.freeze({
        getItem(key){return root.localStorage.getItem(key);},
        setItem(key,value){root.localStorage.setItem(key,value);},
        removeItem(key){root.localStorage.removeItem(key);}
    });
    root.LocalPreferences=Object.freeze({
        storage,
        read(key){try{return storage.getItem(key);}catch{return null;}},
        bind(control,key,report){
            const prop=control.type==='checkbox'?'checked':'value';
            let saved=control[prop];
            control.addEventListener('change',()=>{
                const next=control[prop];
                try{storage.setItem(key,String(next));saved=next;}
                catch{control[prop]=saved;report();}
            });
        }
    });
})(window);
