"""Launch the pinned Honcho API/deriver with Nocheh's scoped egress binding."""
import os
import runpy
import sys
sys.path.insert(0,'/app')
from boundary import WorkspaceMiddleware,bind_dreams,bind_earlier,bind_hiding,bind_reconciler,bind_saving,bind_worker,install_transport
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
    from src.crud.representation import RepresentationManager
    from src.utils import summarizer
    from src.utils.retryable_errors import is_retryable_db_error,is_retryable_error
    from outage import Pause,bind_claims,bind_failures,bind_learning,bind_told
    unreachable=lambda error:is_retryable_error(error) and not is_retryable_db_error(error)
    bind_told(summarizer,('create_short_summary','create_long_summary'),summarizer,'_create_summary',unreachable)
    # Inside bind_earlier, which learns again what a removed message was in.
    bind_told(RepresentationManager,('save_representation',),consumer,'process_representation_tasks_batch',unreachable)
    import datetime
    import src.deriver.deriver as deriver
    from src.dependencies import tracked_db
    from sqlalchemy import text as sql_text
    bind_earlier(consumer,deriver,tracked_db,sql_text,datetime.timedelta)
    import src.crud as crud
    from sqlalchemy import text
    bind_hiding(crud,text)
    bind_saving(crud,text)
    import src.reconciler.sync_vectors as sync_vectors
    bind_reconciler(sync_vectors)
    import src.crud.deriver as claims
    import src.deriver.queue_manager as queue_manager
    from sqlalchemy import and_,false
    from src.embedding_client import embedding_client
    pause=Pause()
    bind_claims((claims,queue_manager),claims.PAUSE_EXEMPT_TASK_TYPES,pause,false,and_)
    bind_failures(queue_manager,claims.PAUSE_EXEMPT_TASK_TYPES,pause,unreachable,text)
    bind_learning(consumer,embedding_client.embed,pause)
    runpy.run_module('src.deriver',run_name='__main__')
else: raise SystemExit('invalid_mode')
