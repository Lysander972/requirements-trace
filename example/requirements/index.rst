Example
=======

.. source:: 整数求和
   :id: 11111111-1111-4111-8111-111111111111
   :status: active
   :source: Example

   1. 返回两个整数之和。

.. interpretation:: 输入和输出
   :id: 22222222-2222-4222-8222-222222222222
   :status: active
   :implements: 11111111-1111-4111-8111-111111111111

   对两个整数执行加法并返回数值结果。

.. decision:: 使用加法运算符
   :id: 33333333-3333-4333-8333-333333333333
   :status: active
   :implements: 22222222-2222-4222-8222-222222222222

   示例输入在安全整数范围内，直接使用数值加法。

.. design:: 返回求和结果
   :id: 44444444-4444-4444-8444-444444444444
   :status: active
   :implements: 33333333-3333-4333-8333-333333333333

   .. code-block:: gherkin

      # language: zh-CN
      功能: 求和
        场景: 相加
          当 计算 2 加 3
          那么 结果为 5

.. implementation:: 计算
   :id: 55555555-5555-4555-8555-555555555555
   :status: active
   :implements: 44444444-4444-4444-8444-444444444444

   执行加法后把值保存在当前场景中。

.. verification:: 结果断言
   :id: 66666666-6666-4666-8666-666666666666
   :status: active
   :implements: 55555555-5555-4555-8555-555555555555

   断言 2 加 3 的结果为 5。

.. needimport:: sources

.. needtable::
   :columns: id;type;title;status;implements;implements_back
