import assert from 'node:assert/strict'
export function register({When, Then}){
 When('计算 {int} 加 {int}',function(a,b){this.sum=a+b})
 Then('结果为 {int}',function(expected){assert.equal(this.sum,expected)})
}
