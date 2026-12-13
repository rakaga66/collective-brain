"""The official MCP SDK talks to the server as any client would. Run: uv run --with mcp python tests/sdk.py"""
import asyncio
import json
import os
import tempfile
from contextlib import AsyncExitStack
from pathlib import Path
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

SERVER = Path(__file__).resolve().parents[1] / 'brain-mcp.mjs'

async def main(root):
    async with AsyncExitStack() as stack:
        async def connect(name):
            env = dict(os.environ, BRAIN_HOME=root, BRAIN_ROOT=root, BRAIN_IDENTITY=name)
            transport = await stack.enter_async_context(stdio_client(StdioServerParameters(command='node', args=[str(SERVER)], env=env)))
            session = await stack.enter_async_context(ClientSession(*transport))
            init = await session.initialize()
            tools = (await session.list_tools()).tools
            assert init.server_info.name == 'collective-brain', init.server_info.name
            assert len(tools) == 10
            async def invoke(tool, **args):
                result = await session.call_tool('brain_'+tool,args)
                assert not result.is_error, result
                return json.loads(result.content[0].text)
            # a join that names no project is refused: there is no default one
            refused = await session.call_tool('brain_join',dict(name=name))
            assert refused.is_error, refused
            await invoke('join',name=name,project='sdk')
            return invoke
        a,b=await connect('producer'),await connect('consumer')
        await a('claim', key='palette', title='تحديد الألوان')
        await b('claim', key='page', title='تصميم الصفحة')
        await a('finish', key='palette', outputs={'brand':'#263ae2'})
        offer=await a('link', source='palette',output='brand',target='page',input='primary')
        await b('accept', id=offer['id'])
        result=await b('inputs', key='page')
        assert result['inputs']['primary']=='#263ae2'
        print('PASS MCP SDK / started by its own path / 10 tools / no default project / 2 sessions / mapped input')

if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as root:
        asyncio.run(main(root))
