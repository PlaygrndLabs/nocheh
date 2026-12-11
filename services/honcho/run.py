"""Launch the pinned Honcho API/deriver with Nocheh's scoped egress binding."""
import os
import runpy
import sys
sys.path.insert(0,'/app')
from boundary import WorkspaceMiddleware,bind_dreams,bind_earlier,bind_hiding,bind_reconciler,bind_worker,install_transport
import httpx
install_transport(httpx,background=sys.argv[1:2]==['deriver'])
if sys.argv[1]=='api':
    from src.main import app
    from provenance import install
    install(app)
    app.add_middleware(WorkspaceMiddleware)
    import uvicorn
    uvicorn.run(app,host='0.0.0.0',port=8000,log_level='warning',access_log=False)
elif sys.argv[1]=='deriver':
    from src.deriver.queue_manager import QueueManager,parse_work_unit_key
    bind_worker(QueueManager,parse_work_unit_key)
    import src.deriver.consumer as consumer
    bind_dreams(consumer)
    import datetime
    import src.deriver.deriver as deriver
    from src.dependencies import tracked_db
    from sqlalchemy import text as sql_text
    bind_earlier(consumer,deriver,tracked_db,sql_text,datetime.timedelta)
    import src.crud as crud
    from sqlalchemy import text
    bind_hiding(crud,text)
    import src.reconciler.sync_vectors as sync_vectors
    bind_reconciler(sync_vectors)
    runpy.run_module('src.deriver',run_name='__main__')
else: raise SystemExit('invalid_mode')
