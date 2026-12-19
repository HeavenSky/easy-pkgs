'use strict';

for (const name of ['debug', 'bytes', '@babel/helper-validator-identifier']) {
  console.log(require.resolve(name), !!require(name));
}
